#import <Cocoa/Cocoa.h>

@interface DTMMetadataCacheActions : NSObject
@property (nonatomic, strong) NSURL *folderURL;
- (void)showInFinder:(id)sender;
@end

@implementation DTMMetadataCacheActions

- (void)showInFinder:(id)sender {
    if (![NSWorkspace.sharedWorkspace selectFile:nil inFileViewerRootedAtPath:self.folderURL.path]) {
        NSLog(@"Could not open the old DTM image cache in Finder.");
        NSBeep();
    }
}

@end

void dtm_show_metadata_cache_alert(void *window, const char *folder) {
    NSWindow *parent = (__bridge NSWindow *)window;
    DTMMetadataCacheActions *actions = [[DTMMetadataCacheActions alloc] init];
    actions.folderURL = [NSURL fileURLWithFileSystemRepresentation:folder
                                                      isDirectory:YES
                                                    relativeToURL:nil];

    NSAlert *alert = [[NSAlert alloc] init];
    alert.messageText = @"Thanks for updating DTM";
    alert.informativeText = @"While cleaning up the previous version, we found some untracked images left in the old cache.";
    alert.alertStyle = NSAlertStyleInformational;
    [alert addButtonWithTitle:@"Do Nothing"];
    [alert addButtonWithTitle:@"Move to Trash"];

    // An accessory button can open Finder without ending the sheet.
    NSButton *finder = [NSButton buttonWithTitle:@"Show in Finder"
                                         target:actions
                                         action:@selector(showInFinder:)];
    [finder sizeToFit];
    alert.accessoryView = finder;
    [alert beginSheetModalForWindow:parent completionHandler:^(NSModalResponse response) {
        // Capturing actions here also keeps the Finder button's target alive.
        if (response != NSAlertSecondButtonReturn) {
            return;
        }
        NSError *error = nil;
        if (![NSFileManager.defaultManager trashItemAtURL:actions.folderURL
                                        resultingItemURL:nil
                                                   error:&error]) {
            NSAlert *failure = [NSAlert alertWithError:error];
            [failure beginSheetModalForWindow:parent completionHandler:nil];
        }
    }];
}
