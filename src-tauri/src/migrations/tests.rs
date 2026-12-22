use super::*;

fn setup(root: &Path) -> Result<MediaPaths> {
    fs::create_dir_all(root.join("tauri-plugin-valtio"))?;
    let paths = MediaPaths::current(root);
    fs::create_dir(&paths.images)?;
    Ok(paths)
}

fn item(id: &str, kind: &str) -> Value {
    json!({
        "id": id, "type": kind, "loadedAt": 1730000000000_i64,
        "source": {"loadedFrom": "clipboard", "type": kind, "uti": null}
    })
}

fn write_json(path: &Path, value: Value) -> Result<()> {
    fs::write(path, serde_json::to_vec(&value)?)?;
    Ok(())
}

fn destination(paths: &MediaPaths) -> Result<Value> {
    read_store(&paths.store)?.context("missing destination")
}

#[tokio::test]
async fn first_launch_runs_applicable_migrations_without_creating_media() -> Result<()> {
    let root = tempfile::tempdir()?;
    let db = Database::connect("sqlite::memory:").await?;
    Migrator::up(&db, None).await?;
    let current = Version::new(0, 7, 0);
    let order = Versions::ordered()
        .into_iter()
        .map(|v| v.as_str())
        .collect::<Vec<_>>();
    assert_eq!(order, ["0.5.0", "0.7.0"]);
    assert!(!should_run(&None, &Version::new(0, 6, 3), "0.7.0"));
    assert!(run_version_migrations(root.path(), &current, &db)
        .await?
        .is_none());
    assert_eq!(fs::read_to_string(version_file(root.path())?)?, "0.7.0");
    assert!(!root.path().join("tauri-plugin-valtio").exists());
    assert!(!MediaPaths::current(root.path()).media.exists());
    Ok(())
}

#[test]
fn index_without_history_leaves_everything_untouched() -> Result<()> {
    let root = tempfile::tempdir()?;
    let paths = setup(root.path())?;
    fs::write(&paths.index, "invalid")?;
    fs::write(&paths.store, "existing")?;
    fs::write(paths.images.join("extra"), "old")?;
    assert_eq!(migrate_0_7_0(&paths), None);
    assert_eq!(fs::read_to_string(&paths.store)?, "existing");
    assert!(paths.index.exists());
    assert!(!paths.media.exists());
    Ok(())
}

#[tokio::test]
async fn upgrades_once_even_when_skipping_releases_and_history_is_later_cleared() -> Result<()> {
    for current in [Version::new(0, 7, 0), Version::new(0, 9, 1)] {
        let root = tempfile::tempdir()?;
        let paths = setup(root.path())?;
        let version = version_file(root.path())?;
        fs::write(&version, "0.6.3\n")?;
        let history = json!({"items":[item("a1b2c3d4e5f6", "png")]});
        let cached = paths.images.join("a1b2c3d4e5f6.png");
        fs::write(&cached, "data")?;
        fs::write(paths.images.join("extra"), "leftover")?;
        write_json(&paths.metadata, history.clone())?;
        let db = sea_orm::DatabaseConnection::default();
        assert_eq!(
            run_version_migrations(root.path(), &current, &db).await?,
            Some(paths.images.clone())
        );
        assert_eq!(destination(&paths)?["items"][0]["id"], "a1b2c3d4e5f6");
        assert_eq!(fs::read_to_string(&version)?, current.to_string());

        // Simulate incomplete cleanup and a user clearing their new history.
        write_json(&paths.store, json!({"items":[]}))?;
        fs::remove_file(paths.media.join("a1b2c3d4e5f6.png"))?;
        write_json(&paths.metadata, history)?;
        fs::write(&cached, "data")?;
        for next in [current, Version::new(1, 0, 0)] {
            assert!(run_version_migrations(root.path(), &next, &db)
                .await?
                .is_none());
            assert_eq!(destination(&paths)?, json!({"items":[]}));
            assert!(cached.exists() && paths.metadata.exists());
        }
    }
    Ok(())
}

#[test]
fn preserves_order_source_pins_and_exact_image_bytes_when_creating_store() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let root = tmp.path().join("测试 100% #?&+");
    let paths = setup(&root)?;
    fs::create_dir(&paths.media)?;
    let source = json!({"type":"png", "source":"project", "projectFile":"/a", "nodeId":35,
        "tensorId":"tensor", "extra":{"pose":[1,2,3]}});
    let mut items = vec![];
    let mut index = json!({"images":{}});
    let kinds = ["png", "jpg", "webp", "tiff", "png"];
    for (i, kind) in kinds.iter().enumerate() {
        let id = format!("test{i:08}");
        let name = format!("{id}.{kind}");
        fs::write(paths.images.join(&name), [0xff, i as u8, 0, 0x80])?;
        let mut entry = item(&id, kind);
        entry["loadedAt"] = json!(1730000000000_i64 + i as i64);
        if i < 2 {
            entry["source"] = source.clone();
            entry["pin"] = json!(3 - i);
        } else if i == 2 {
            entry["pin"] = json!(0);
        } else if i == 3 {
            entry["pin"] = json!("1");
        }
        items.push(entry);
        index["images"][&id] = json!({"id":id,"type":kind});
    }
    // Exercise copy fallback when an earlier attempt already linked this file.
    let first = "test00000000.png";
    fs::hard_link(paths.images.join(first), paths.media.join(first))?;
    write_json(&paths.metadata, json!({"maxHistory":10,"items":items}))?;
    write_json(&paths.index, index)?;
    assert_eq!(convert_history(&paths)?, Some((5, 0, 0)));
    let result = destination(&paths)?;
    let records = result["items"].as_array().context("items")?;
    assert_eq!(records.len(), items.len());
    for (i, (record, entry)) in records.iter().zip(&items).enumerate() {
        let name = format!("test{i:08}.{}", kinds[i]);
        let path = paths.media.join(&name);
        assert_eq!(fs::read(&path)?, [0xff, i as u8, 0, 0x80]);
        let url = asset_url(&path)?;
        assert!(url.contains("%E6%B5%8B%E8%AF%95%20100%25%20%23%3F%26%2B"));
        assert_eq!(
            record,
            &json!({
                "id":entry["id"], "type":kinds[i], "source":entry["source"], "createdAt":entry["loadedAt"],
                "storage":{"kind":"app","fname":name}, "url":url, "thumbUrl":url,
                "$col":{"metadata":{"pin":if i < 2 {json!(3-i)} else {Value::Null}}}
            })
        );
    }
    assert!(!paths.images.exists() && !paths.metadata.exists() && !paths.index.exists());
    assert_eq!(fs::read_dir(paths.media)?.count(), 5);
    Ok(())
}

#[cfg(unix)]
#[test]
fn matches_tauri_encode_uri_component() -> Result<()> {
    assert_eq!(
        asset_url(Path::new("/aZ09-_.!~*'() /\\?#&%+é"))?,
        "asset://localhost/%2FaZ09-_.!~*'()%20%2F%5C%3F%23%26%25%2B%C3%A9"
    );
    Ok(())
}

#[cfg(unix)]
#[test]
fn video_only_history_needs_no_index_or_online_files() -> Result<()> {
    let root = tempfile::tempdir()?;
    let paths = setup(root.path())?;
    fs::remove_dir(&paths.images)?;
    let mut local = item("local0000001", "mov");
    local["filePath"] = json!("/Volumes/Offline/é #%.mov");
    local["source"]["file"] = json!("/ignored.mov");
    local["url"] = json!("asset://localhost/stale");
    let mut fallback = item("local0000002", "m4v");
    fallback["source"]["file"] = json!("files:///Volumes/A%20B/100%25.m4v");
    let mut remote = item("video0000003", "mp4");
    remote["url"] = json!("https://example.com/v.mp4?x=%23#t=5");
    let mut webm = item("video0000004", "webm");
    webm["source"]["url"] = json!("http://example.org/v.webm");
    let mut file_url = item("video0000005", "mov");
    file_url["filePath"] = json!("file:///Volumes/%C3%A9.mov");
    let mut invalid = item("video0000006", "mov");
    invalid["filePath"] = json!("../relative.mov");
    invalid["url"] = json!("ftp://example.org/v.mov");
    write_json(
        &paths.metadata,
        json!({"items":[local, fallback, remote, webm, file_url, invalid, item("video0000007", "mp4")]}),
    )?;
    assert_eq!(convert_history(&paths)?, Some((0, 5, 2)));
    let store = destination(&paths)?;
    let items = &store["items"];
    assert_eq!(
        items[0]["storage"],
        json!({"kind":"file","path":"/Volumes/Offline/é #%.mov"})
    );
    assert_eq!(
        items[0]["url"],
        "asset://localhost/%2FVolumes%2FOffline%2F%C3%A9%20%23%25.mov"
    );
    assert_eq!(
        items[1]["storage"],
        json!({"kind":"file","path":"/Volumes/A B/100%.m4v"})
    );
    assert_eq!(items[4]["storage"]["path"], "/Volumes/é.mov");
    for (i, url) in [(2, &remote["url"]), (3, &webm["source"]["url"])] {
        assert_eq!(items[i]["storage"], json!({"kind":"url","url":url}));
        assert_eq!(&items[i]["url"], url);
    }
    for record in items.as_array().context("items")? {
        assert_eq!(record["url"], record["thumbUrl"]);
    }
    assert!(!paths.media.exists());
    Ok(())
}

#[test]
fn skips_bad_entries_and_missing_images_and_keeps_unreferenced_files() -> Result<()> {
    let root = tempfile::tempdir()?;
    let paths = setup(root.path())?;
    let outside = root.path().join("abcdefghi.png");
    fs::write(&outside, "outside")?;
    for name in [
        "unknown00001.gif",
        "orphan000001.jpg",
        "badsource001.png",
        "working00001.png",
        "UPPER0000001.png",
    ] {
        fs::write(paths.images.join(name), name)?;
    }
    let mut bad_source = item("badsource001", "png");
    bad_source["source"] = json!(null);
    let mut bad_date = item("badloaded001", "jpg");
    bad_date["loadedAt"] = json!("now");
    let good = item("working00001", "png");
    write_json(
        &paths.metadata,
        json!({"items":[null, {}, item("short","png"), item("../abcdefghi","png"),
        item("UPPER0000001","png"), item("unknown00001","gif"), item("pathattack01","../png"),
        bad_source, bad_date, item("missing00001","png"), good, good]}),
    )?;
    write_json(
        &paths.index,
        json!({"images":{"orphan000001":{"id":"orphan000001","type":"jpg"}}}),
    )?;
    assert_eq!(convert_history(&paths)?, Some((1, 0, 11)));
    assert_eq!(destination(&paths)?["items"][0]["id"], "working00001");
    assert_eq!(fs::read_to_string(&outside)?, "outside");
    assert_eq!(count_leftovers(&paths.images)?, 4);
    assert!(paths.images.join("orphan000001.jpg").exists());
    assert!(!paths.index.exists() && !paths.metadata.exists());
    Ok(())
}

#[test]
fn skipped_entry_suppresses_cleanup_prompt_even_without_transfer_errors() -> Result<()> {
    let root = tempfile::tempdir()?;
    let paths = setup(root.path())?;
    let image = paths.images.join("unknown00001.gif");
    fs::write(&image, "original")?;
    write_json(
        &paths.metadata,
        json!({"items":[item("unknown00001","gif")]}),
    )?;
    assert_eq!(migrate_0_7_0(&paths), None);
    assert_eq!(destination(&paths)?, json!({"items":[]}));
    assert_eq!(fs::read_to_string(image)?, "original");
    Ok(())
}

#[test]
fn failed_transfer_suppresses_cleanup_prompt_and_publishes_other_images() -> Result<()> {
    let root = tempfile::tempdir()?;
    let paths = setup(root.path())?;
    let blocked = "blocked00001.jpg";
    let good = "working00001.png";
    fs::write(paths.images.join(blocked), "keep")?;
    fs::write(paths.images.join(good), "transfer")?;
    fs::create_dir_all(paths.media.join(blocked))?;
    write_json(
        &paths.metadata,
        json!({"items":[item("blocked00001","jpg"), item("working00001","png")]}),
    )?;
    assert_eq!(migrate_0_7_0(&paths), None);
    let store = destination(&paths)?;
    assert_eq!(store["items"].as_array().context("items")?.len(), 1);
    assert_eq!(store["items"][0]["storage"]["fname"], good);
    assert_eq!(fs::read_to_string(paths.images.join(blocked))?, "keep");
    assert!(!paths.images.join(good).exists());
    assert_eq!(fs::read_to_string(paths.media.join(good))?, "transfer");
    Ok(())
}

#[cfg(unix)]
#[test]
fn cache_symlinks_cannot_redirect_transfers() -> Result<()> {
    use std::os::unix::fs::symlink;
    let root = tempfile::tempdir()?;
    let paths = setup(root.path())?;
    let outside = root.path().join("outside");
    fs::write(&outside, "untouched")?;
    let name = "working00001.png";
    symlink(&outside, paths.images.join(name))?;
    write_json(
        &paths.metadata,
        json!({"items":[item("working00001","png")]}),
    )?;
    assert_eq!(convert_history(&paths)?, Some((0, 0, 1)));
    assert!(!paths.media.join(name).exists());
    assert!(paths.images.join(name).is_symlink());
    assert_eq!(fs::read_to_string(outside)?, "untouched");
    Ok(())
}

#[test]
fn merges_history_without_replacing_existing_memberships_or_snapshots() -> Result<()> {
    let root = tempfile::tempdir()?;
    let paths = setup(root.path())?;
    fs::create_dir(&paths.media)?;
    let existing = json!({
        "extra": true,
        "items": [
            {"id":"existing0001", "storage":{"kind":"app","fname":"existing0001.png"},
             "$col":{"metadata":{"pin":4},"icompare":{"pin":1}}},
            {"id":"existing0002", "storage":{"kind":"app","fname":"snapshot0001.png"},
             "$col":{"icompare":{"pin":null}}}
        ]
    });
    write_json(&paths.store, existing.clone())?;
    for name in ["existing0001.png", "snapshot0001.png"] {
        fs::write(paths.media.join(name), "current")?;
        fs::write(paths.images.join(name), "legacy")?;
    }
    fs::write(paths.images.join("incoming0001.png"), "import")?;
    let incoming = item("incoming0001", "png");
    write_json(
        &paths.metadata,
        json!({"items":[item("existing0001","png"),
        item("snapshot0001","png"), incoming]}),
    )?;
    write_json(&paths.index, json!({"images":{}}))?;
    assert_eq!(convert_history(&paths)?, Some((1, 0, 2)));
    let mut expected = existing;
    expected["items"]
        .as_array_mut()
        .context("items")?
        .push(convert_item(&incoming, &paths.media)?);
    assert_eq!(destination(&paths)?, expected);
    for name in ["existing0001.png", "snapshot0001.png"] {
        assert_eq!(fs::read_to_string(paths.media.join(name))?, "current");
        assert_eq!(fs::read_to_string(paths.images.join(name))?, "legacy");
    }
    assert_eq!(
        fs::read_to_string(paths.media.join("incoming0001.png"))?,
        "import"
    );
    assert!(!paths.metadata.exists() && !paths.index.exists());
    Ok(())
}

#[test]
fn invalid_destination_aborts_before_transferring_images() -> Result<()> {
    let root = tempfile::tempdir()?;
    let paths = setup(root.path())?;
    write_json(
        &paths.metadata,
        json!({"items":[item("incoming0001","png")]}),
    )?;
    write_json(&paths.index, json!({"images":{}}))?;
    let image = paths.images.join("incoming0001.png");
    fs::write(&image, "original")?;
    for invalid in [
        "{",
        "{}",
        "null",
        "[]",
        "42",
        r#"{"items":{}}"#,
        r#"{"items":[{}]}"#,
    ] {
        fs::write(&paths.store, invalid)?;
        assert!(convert_history(&paths).is_err());
        assert_eq!(fs::read_to_string(&paths.store)?, invalid);
        assert!(paths.metadata.exists() && paths.index.exists());
        assert_eq!(fs::read_to_string(&image)?, "original");
        assert!(!paths.media.exists());
    }
    Ok(())
}

#[test]
fn empty_history_preserves_existing_store_and_reports_leftovers() -> Result<()> {
    let root = tempfile::tempdir()?;
    let paths = setup(root.path())?;
    fs::write(paths.images.join("other"), "untouched")?;
    write_json(&paths.metadata, json!({"items":[]}))?;
    let existing = json!({"items":[{"id":"keep"}]});
    write_json(&paths.store, existing.clone())?;
    assert_eq!(migrate_0_7_0(&paths), Some(paths.images.clone()));
    assert_eq!(destination(&paths)?, existing);
    assert_eq!(fs::read_to_string(paths.images.join("other"))?, "untouched");
    Ok(())
}

#[test]
fn invalid_source_documents_abort_before_preparing_files() -> Result<()> {
    let root = tempfile::tempdir()?;
    let paths = setup(root.path())?;
    let image = paths.images.join("working00001.png");
    fs::write(&image, "original")?;
    fs::write(&paths.store, "unchanged")?;
    let valid = json!({"items":[item("working00001","png")]}).to_string();
    for (metadata, index) in [
        ("{", "{}"),
        ("[[]]", "{}"),
        ("{}", "{}"),
        (r#"{"items":{}}"#, "{}"),
        (&valid, "{"),
        (&valid, r#"{"images":[]}"#),
        (&valid, "{}"),
    ] {
        fs::write(&paths.metadata, metadata)?;
        fs::write(&paths.index, index)?;
        assert!(convert_history(&paths).is_err());
        assert_eq!(fs::read_to_string(&paths.metadata)?, metadata);
        assert_eq!(fs::read_to_string(&paths.index)?, index);
        assert_eq!(fs::read_to_string(&image)?, "original");
        assert_eq!(fs::read_to_string(&paths.store)?, "unchanged");
        assert!(!paths.media.exists());
    }
    Ok(())
}

#[tokio::test]
async fn unreadable_destination_keeps_sources_but_advances_version() -> Result<()> {
    let root = tempfile::tempdir()?;
    let paths = setup(root.path())?;
    fs::write(version_file(root.path())?, "0.6.1")?;
    let image = paths.images.join("working00001.png");
    fs::write(&image, "original")?;
    write_json(
        &paths.metadata,
        json!({"items":[item("working00001","png")]}),
    )?;
    write_json(&paths.index, json!({"images":{}}))?;
    fs::create_dir(&paths.store)?;
    let db = sea_orm::DatabaseConnection::default();
    let current = Version::new(0, 7, 0);
    assert_eq!(
        run_version_migrations(root.path(), &current, &db).await?,
        None
    );
    assert_eq!(fs::read_to_string(version_file(root.path())?)?, "0.7.0");
    assert_eq!(fs::read_to_string(&image)?, "original");
    assert!(paths.index.exists() && paths.metadata.exists());
    assert_eq!(
        fs::read_dir(root.path().join("tauri-plugin-valtio"))?.count(),
        3
    );
    fs::remove_dir(&paths.store)?;
    fs::write(&paths.store, "new history")?;
    assert!(run_version_migrations(root.path(), &current, &db)
        .await?
        .is_none());
    assert_eq!(fs::read_to_string(&paths.store)?, "new history");
    Ok(())
}

#[test]
fn isolates_vite_modes_and_valtio_debug_suffix() -> Result<()> {
    let root = tempfile::tempdir()?;
    fs::create_dir(root.path().join("tauri-plugin-valtio"))?;
    let prod = MediaPaths::new(root.path(), false, false, false);
    let dev = MediaPaths::new(root.path(), true, true, false);
    let e2e = MediaPaths::new(root.path(), false, true, true);
    let debug = MediaPaths::new(root.path(), false, true, false);
    assert!(debug.store.ends_with("tauri-plugin-valtio/media.dev.json"));
    assert!(MediaPaths::new(root.path(), true, true, true)
        .index
        .ends_with("e2e_images.dev.json"));
    assert!(MediaPaths::new(root.path(), false, false, true)
        .metadata
        .ends_with("e2e_metadata.json"));
    for (paths, prefix, suffix) in [
        (&prod, "", ".json"),
        (&dev, "dev_", ".dev.json"),
        (&e2e, "e2e_", ".dev.json"),
    ] {
        assert!(paths
            .metadata
            .ends_with(format!("{prefix}metadata{suffix}")));
        assert!(paths.store.ends_with(format!("{prefix}media{suffix}")));
        assert!(paths.images.ends_with(format!("{prefix}images")));
        assert!(paths.media.ends_with(format!("{prefix}media")));
        fs::create_dir(&paths.images)?;
        fs::write(paths.images.join("working00001.png"), prefix)?;
        write_json(
            &paths.metadata,
            json!({"items":[item("working00001","png")]}),
        )?;
    }
    for (paths, prefix) in [(&dev, "dev_"), (&e2e, "e2e_"), (&prod, "")] {
        assert_eq!(convert_history(paths)?, Some((1, 0, 0)));
        assert_eq!(
            fs::read_to_string(paths.media.join("working00001.png"))?,
            prefix
        );
    }
    Ok(())
}
