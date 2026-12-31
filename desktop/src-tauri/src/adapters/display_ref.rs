use crate::domain::model::MediaRef;

/// Only an exact content-addressed image reference is accepted. The URI
/// never carries a library name or a filesystem path.
pub(crate) fn parse(path: &str) -> Option<MediaRef> {
    let mut fields = path.strip_prefix('/')?.split('.');
    let image = MediaRef {
        hash: fields.next()?.into(),
        ext: fields.next()?.into(),
        w: fields.next()?.parse().ok()?,
        h: fields.next()?.parse().ok()?,
        bytes: fields.next()?.parse().ok()?,
    };
    if fields.next().is_some() || image.w == 0 || image.h == 0 || image.bytes == 0 {
        return None;
    }
    super::media::filename(&image).ok()?;
    Some(image)
}

#[cfg(test)]
mod tests {
    use super::parse;
    #[test]
    fn only_canonical_media_identifiers() {
        let hash = "a".repeat(64);
        assert!(parse(&format!("/{hash}.webp.1920.1080.335012")).is_some());
        for invalid in ["/../x", "/%2e%2e/a", "/bad.png.1.2.3", &format!("/{hash}.svg.1.1.10"),
            &format!("/{hash}.png.1.1.10.more"), &format!("/{hash}.png.0.1.20")] {
            assert!(parse(invalid).is_none());
        }
    }
}
