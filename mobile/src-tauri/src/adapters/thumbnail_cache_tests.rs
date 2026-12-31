use super::*;
use std::{
    fs,
    path::PathBuf,
    sync::atomic::{AtomicUsize, Ordering},
    time::{Duration, UNIX_EPOCH},
};

static NEXT: AtomicUsize = AtomicUsize::new(0);
struct Scratch(PathBuf);
impl Scratch {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!(
            "cs2-thumb-cache-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
    fn entry(&self, media: &MediaRef) -> PathBuf {
        self.0.join("thumbnails-v1").join(name(media))
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn png(w: u32, h: u32) -> Vec<u8> {
    let mut output = std::io::Cursor::new(Vec::new());
    image::DynamicImage::new_rgb8(w, h)
        .write_to(&mut output, image::ImageFormat::Png)
        .unwrap();
    output.into_inner()
}
fn media(id: u8) -> MediaRef {
    MediaRef {
        hash: format!("{id:064x}"),
        ext: "png".into(),
        w: 800,
        h: 600,
        bytes: 1234,
    }
}
fn age(path: &Path, seconds: u64) {
    fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(path)
        .unwrap()
        .set_times(fs::FileTimes::new().set_modified(UNIX_EPOCH + Duration::from_secs(seconds)))
        .unwrap();
}

#[test]
fn cache_round_trips_across_reopen_and_keys_all_source_metadata() {
    let scratch = Scratch::new();
    let source = media(1);
    let thumbnail = png(320, 240);
    let cache = ThumbnailCache::open(&scratch.0).unwrap();
    assert!(cache.get(&source).is_none());
    cache.put(&source, &thumbnail);
    assert_eq!(cache.get(&source), Some(thumbnail.clone()));
    drop(cache);
    let reopened = ThumbnailCache::open(&scratch.0).unwrap();
    assert_eq!(reopened.get(&source), Some(thumbnail));
    for changed in [
        MediaRef {
            w: 801,
            ..source.clone()
        },
        MediaRef {
            h: 601,
            ..source.clone()
        },
        MediaRef {
            bytes: 1235,
            ..source.clone()
        },
        MediaRef {
            ext: "jpg".into(),
            ..source.clone()
        },
        media(2),
    ] {
        assert!(reopened.get(&changed).is_none());
    }
}

#[test]
fn invalid_version_metadata_digest_encoding_and_oversized_png_are_misses() {
    let scratch = Scratch::new();
    let cache = ThumbnailCache::open(&scratch.0).unwrap();
    let source = media(1);
    let thumbnail = png(320, 240);
    cache.put(&source, &thumbnail);
    let valid: serde_json::Value =
        serde_json::from_slice(&fs::read(scratch.entry(&source)).unwrap()).unwrap();
    for (field, value) in [
        ("version", serde_json::json!(2)),
        ("source", serde_json::to_value(media(2)).unwrap()),
        ("png_hash", serde_json::json!("wrong")),
        ("png", serde_json::json!("%%%")),
        ("unexpected", serde_json::json!(1)),
        ("png", serde_json::json!(STANDARD.encode(png(321, 1)))),
    ] {
        let mut record = valid.clone();
        record[field] = value;
        fs::write(scratch.entry(&source), serde_json::to_vec(&record).unwrap()).unwrap();
        assert!(cache.get(&source).is_none(), "{field}");
        assert!(!scratch.entry(&source).exists());
    }
    for bytes in [
        b"not json".to_vec(),
        vec![b' '; MAX_ENTRY_BYTES as usize + 1],
    ] {
        fs::write(scratch.entry(&source), bytes).unwrap();
        assert!(cache.get(&source).is_none());
    }
}

#[test]
fn count_limit_evicts_oldest_and_get_refreshes_recency() {
    let scratch = Scratch::new();
    let mut cache = ThumbnailCache::open(&scratch.0).unwrap();
    cache.max_entries = 2;
    let thumbnail = png(2, 2);
    cache.put(&media(1), &thumbnail);
    age(&scratch.entry(&media(1)), 1);
    cache.put(&media(2), &thumbnail);
    age(&scratch.entry(&media(2)), 2);
    assert!(cache.get(&media(1)).is_some());
    assert!(
        fs::metadata(scratch.entry(&media(1)))
            .unwrap()
            .modified()
            .unwrap()
            > UNIX_EPOCH + Duration::from_secs(2)
    );
    cache.put(&media(3), &thumbnail);
    assert!(scratch.entry(&media(1)).exists());
    assert!(!scratch.entry(&media(2)).exists());
    assert!(scratch.entry(&media(3)).exists());
}

#[test]
fn byte_limit_and_open_pruning_count_only_owned_regular_entries() {
    let scratch = Scratch::new();
    let mut cache = ThumbnailCache::open(&scratch.0).unwrap();
    let thumbnail = png(2, 2);
    cache.put(&media(1), &thumbnail);
    let size = fs::metadata(scratch.entry(&media(1))).unwrap().len();
    age(&scratch.entry(&media(1)), 1);
    cache.max_bytes = size + 5;
    fs::write(scratch.0.join("thumbnails-v1/notes.txt"), b"keep").unwrap();
    let unicode_name = format!("{}a.json", "图".repeat(21));
    fs::write(scratch.0.join("thumbnails-v1").join(&unicode_name), b"keep").unwrap();
    fs::create_dir(scratch.0.join("thumbnails-v1").join(name(&media(4)))).unwrap();
    cache.put(&media(2), &thumbnail);
    assert!(!scratch.entry(&media(1)).exists());
    assert!(scratch.entry(&media(2)).exists());
    assert_eq!(
        fs::read(scratch.0.join("thumbnails-v1/notes.txt")).unwrap(),
        b"keep"
    );
    assert_eq!(
        fs::read(scratch.0.join("thumbnails-v1").join(unicode_name)).unwrap(),
        b"keep"
    );
    assert!(scratch.entry(&media(4)).is_dir());
    cache.max_bytes = 0;
    cache.prune().unwrap();
    assert!(!scratch.entry(&media(2)).exists());
    drop(cache);
    // Startup also enforces the real quota, even after an interrupted earlier process.
    let large = scratch.entry(&media(9));
    fs::File::create(&large)
        .unwrap()
        .set_len(MAX_CACHE_BYTES + 1)
        .unwrap();
    let reopened = ThumbnailCache::open(&scratch.0).unwrap();
    assert!(!large.exists());
    assert!(reopened.get(&media(9)).is_none());
}

#[test]
fn concurrent_readers_never_observe_partial_published_records() {
    let scratch = Scratch::new();
    let thumbnail = png(40, 30);
    let source = media(1);
    std::thread::scope(|scope| {
        for _ in 0..6 {
            let thumbnail = &thumbnail;
            let source = &source;
            let root = &scratch.0;
            scope.spawn(move || {
                let cache = ThumbnailCache::open(root).unwrap();
                for _ in 0..10 {
                    cache.put(source, thumbnail);
                    if let Some(bytes) = cache.get(source) {
                        assert_eq!(&bytes, thumbnail);
                    }
                }
            });
        }
    });
    let cache = ThumbnailCache::open(&scratch.0).unwrap();
    assert_eq!(cache.get(&source), Some(thumbnail));
    assert!(fs::read_dir(scratch.0.join("thumbnails-v1"))
        .unwrap()
        .all(|entry| !entry
            .unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with(".stage-")));
}

#[cfg(unix)]
#[test]
fn symlink_records_and_cache_subdirectories_are_never_followed() {
    use std::os::unix::fs::symlink;
    let scratch = Scratch::new();
    let outside = scratch.0.join("outside");
    fs::write(&outside, b"untouched").unwrap();
    let cache = ThumbnailCache::open(&scratch.0).unwrap();
    symlink(&outside, scratch.entry(&media(1))).unwrap();
    assert!(cache.get(&media(1)).is_none());
    cache.put(&media(1), &png(2, 2));
    assert_eq!(fs::read(&outside).unwrap(), b"untouched");
    drop(cache);
    fs::remove_dir_all(scratch.0.join("thumbnails-v1")).unwrap();
    let outside_dir = scratch.0.join("outside-dir");
    fs::create_dir(&outside_dir).unwrap();
    symlink(&outside_dir, scratch.0.join("thumbnails-v1")).unwrap();
    assert!(ThumbnailCache::open(&scratch.0).is_err());
    assert_eq!(fs::read_dir(outside_dir).unwrap().count(), 0);
}
