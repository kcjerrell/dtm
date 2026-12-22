function ImageFallback() {
    return (
        <div
            style={{
                width: "70%",
                alignSelf: "center",
                justifySelf: "center",
                aspectRatio: "1",
                backgroundColor: "var(--chakra-colors-grays-8)",
                WebkitMaskImage: "url(/img_not_available.svg)",
                WebkitMaskSize: "contain",
                WebkitMaskRepeat: "no-repeat",
                WebkitMaskPosition: "center",
                maskImage: "url(/img_not_available.svg)",
                maskSize: "contain",
                maskRepeat: "no-repeat",
                maskPosition: "center",
            }}
        />
    )
}

export default ImageFallback
