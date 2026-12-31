//! In-app version update: GitHub release discovery, checksum verification,
//! pre-update database snapshot and NSIS installer launch.
//!
//! Everything except the network/process code is pure and unit-tested.
use crate::application::AppError;
use std::path::{Path, PathBuf};

pub const RELEASES_URL: &str = "https://api.github.com/repos/Stuberry/cs-tactics/releases?per_page=20";
pub const RELEASES_PAGE: &str = "https://github.com/Stuberry/cs-tactics/releases";
pub const USER_AGENT: &str = "cs-tactics-updater";
pub const SUMS_ASSET: &str = "SHA256SUMS.txt";
const INSTALLER_PREFIX: &str = "cs-tactics_";
const INSTALLER_SUFFIX: &str = "_x64-setup.exe";
pub const SNAPSHOT_DIR: &str = "update-snapshots";
pub const SNAPSHOT_KEEP: usize = 5;

#[derive(Debug, Clone, PartialEq, serde::Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct UpdateRelease {
    pub version: String,
    pub tag: String,
    pub name: String,
    pub notes: String,
    pub published_at: Option<String>,
    pub html_url: String,
    pub asset_name: String,
    #[ts(type = "number")]
    pub asset_size: u64,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct UpdateCheck {
    pub current: String,
    pub latest: Option<UpdateRelease>,
    pub available: bool,
}

#[derive(Debug, Clone, serde::Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct UpdateInstallInput {
    pub version: String,
}

#[derive(Debug, Clone, serde::Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct UpdateProgress {
    #[ts(type = "number")]
    pub downloaded: u64,
    #[ts(type = "number | null")]
    pub total: Option<u64>,
}

/// A release plus the download URLs needed to install it.
#[derive(Debug, Clone, PartialEq)]
pub struct Candidate {
    pub release: UpdateRelease,
    pub installer_url: String,
    pub sums_url: String,
}

pub fn current_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

/// Parse `x.y.z` (numeric parts only).
pub fn parse_version(text: &str) -> Option<(u64, u64, u64)> {
    let mut parts = text.trim().split('.');
    let mut next = || parts.next().filter(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))?.parse::<u64>().ok();
    let version = (next()?, next()?, next()?);
    if parts.next().is_some() { return None; }
    Some(version)
}

/// Version encoded in an installer asset name, e.g. `cs-tactics_0.3.0_x64-setup.exe`.
pub fn installer_version(asset_name: &str) -> Option<(u64, u64, u64)> {
    parse_version(asset_name.strip_prefix(INSTALLER_PREFIX)?.strip_suffix(INSTALLER_SUFFIX)?)
}

pub fn is_newer(candidate: &str, current: &str) -> bool {
    match (parse_version(candidate), parse_version(current)) {
        (Some(a), Some(b)) => a > b,
        _ => false,
    }
}

/// Highest-version non-draft release (prereleases included) that ships both an
/// installer and `SHA256SUMS.txt`.
pub fn latest_candidate(releases: &serde_json::Value) -> Option<Candidate> {
    let mut best: Option<((u64, u64, u64), Candidate)> = None;
    for release in releases.as_array()? {
        if release.get("draft").and_then(|v| v.as_bool()).unwrap_or(false) { continue; }
        let Some(assets) = release.get("assets").and_then(|a| a.as_array()) else { continue };
        let asset_field = |a: &serde_json::Value, k: &str| a.get(k).and_then(|v| v.as_str()).map(str::to_owned);
        let sums_url = assets.iter()
            .find(|a| a.get("name").and_then(|n| n.as_str()) == Some(SUMS_ASSET))
            .and_then(|a| asset_field(a, "browser_download_url"));
        let Some(sums_url) = sums_url else { continue };
        for asset in assets {
            let Some(name) = asset.get("name").and_then(|n| n.as_str()) else { continue };
            let Some(version) = installer_version(name) else { continue };
            let Some(installer_url) = asset_field(asset, "browser_download_url") else { continue };
            if best.as_ref().is_some_and(|(v, _)| *v >= version) { continue; }
            let text = |k: &str| release.get(k).and_then(|v| v.as_str()).unwrap_or("").to_owned();
            let tag = text("tag_name");
            let candidate = Candidate {
                release: UpdateRelease {
                    version: format!("{}.{}.{}", version.0, version.1, version.2),
                    name: if text("name").is_empty() { tag.clone() } else { text("name") },
                    tag,
                    notes: text("body"),
                    published_at: release.get("published_at").and_then(|v| v.as_str()).map(str::to_owned),
                    html_url: release.get("html_url").and_then(|v| v.as_str()).unwrap_or(RELEASES_PAGE).to_owned(),
                    asset_name: name.to_owned(),
                    asset_size: asset.get("size").and_then(|v| v.as_u64()).unwrap_or(0),
                },
                installer_url,
                sums_url: sums_url.clone(),
            };
            best = Some((version, candidate));
        }
    }
    best.map(|(_, c)| c)
}

pub fn check_from(releases: &serde_json::Value, current: &str) -> (UpdateCheck, Option<Candidate>) {
    let candidate = latest_candidate(releases);
    let available = candidate.as_ref().is_some_and(|c| is_newer(&c.release.version, current));
    (UpdateCheck { current: current.to_owned(), latest: candidate.as_ref().map(|c| c.release.clone()), available }, candidate)
}

/// Find `name`'s lowercase hex SHA-256 in a `sha256sum`-style listing.
pub fn find_checksum(sums: &str, name: &str) -> Option<String> {
    sums.lines().find_map(|line| {
        let line = line.trim();
        let (hash, rest) = line.split_once(char::is_whitespace)?;
        let file = rest.trim_start().trim_start_matches('*').trim();
        (file == name && hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit()))
            .then(|| hash.to_ascii_lowercase())
    })
}

/// `yyyymmdd-hhmmss` for seconds since the Unix epoch (UTC).
pub fn utc_stamp(unix_secs: u64) -> String {
    let days = (unix_secs / 86_400) as i64;
    let rem = unix_secs % 86_400;
    // Howard Hinnant's civil_from_days.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!("{year:04}{month:02}{day:02}-{:02}{:02}{:02}", rem / 3600, rem % 3600 / 60, rem % 60)
}

pub fn snapshot_file_name(unix_secs: u64, current: &str) -> String {
    format!("{}-v{current}.sqlite", utc_stamp(unix_secs))
}

/// Delete all but the newest `keep` snapshots (names sort chronologically).
pub fn prune_snapshots(dir: &Path, keep: usize) -> std::io::Result<()> {
    let mut names: Vec<PathBuf> = std::fs::read_dir(dir)?
        .filter_map(Result::ok)
        .filter(|e| e.file_type().map(|t| t.is_file()).unwrap_or(false))
        .map(|e| e.path())
        .filter(|p| p.extension().and_then(|x| x.to_str()) == Some("sqlite"))
        .collect();
    names.sort();
    let excess = names.len().saturating_sub(keep);
    for old in names.into_iter().take(excess) { std::fs::remove_file(old)?; }
    Ok(())
}

pub fn snapshot_dir(app_local_data: &Path) -> PathBuf {
    app_local_data.join(SNAPSHOT_DIR)
}

/// Snapshot the open library database before an update; returns the file written.
pub fn take_snapshot(library: &crate::runtime::LocalLibrary, app_local_data: &Path, unix_secs: u64) -> Result<PathBuf, AppError> {
    let fail = |e: &dyn std::fmt::Display| AppError::new("UPDATE_SNAPSHOT", &format!("更新前备份数据库失败：{e}"));
    let dir = snapshot_dir(app_local_data);
    std::fs::create_dir_all(&dir).map_err(|e| fail(&e))?;
    let mut dest = dir.join(snapshot_file_name(unix_secs, current_version()));
    let mut n = 1;
    while dest.exists() {
        dest = dir.join(format!("{}-{n}.sqlite", snapshot_file_name(unix_secs, current_version()).trim_end_matches(".sqlite")));
        n += 1;
    }
    library.snapshot_database(&dest).map_err(|e| { let _ = std::fs::remove_file(&dest); fail(&e.message) })?;
    prune_snapshots(&dir, SNAPSHOT_KEEP).map_err(|e| fail(&e))?;
    Ok(dest)
}

#[cfg(feature = "desktop")]
pub mod net {
    use super::*;
    use sha2::{Digest, Sha256};
    use std::io::{Read, Write};
    use std::time::{Duration, Instant};

    use crate::update_source::{github_api, mirror_url, system_proxy, trusted_asset};

    fn agent() -> Result<ureq::Agent, AppError> {
        let mut builder = ureq::AgentBuilder::new()
            .timeout_connect(Duration::from_secs(8))
            .timeout_read(Duration::from_secs(30))
            .https_only(true)
            .try_proxy_from_env(true)
            .user_agent(USER_AGENT);
        // Read on every attempt, including after the user toggles a VPN.
        if let Some(proxy) = system_proxy() {
            builder = builder.proxy(ureq::Proxy::new(&proxy)
                .map_err(|_| AppError::new("UPDATE_PROXY", "系统代理格式不受支持"))?);
        }
        Ok(builder.build())
    }

    fn network(_: impl std::fmt::Display) -> AppError {
        AppError::new("UPDATE_NETWORK", "连接更新服务器失败，请检查网络和系统代理")
    }

    fn request(url: &str, accept: &str, token: Option<&str>) -> Result<ureq::Response, AppError> {
        let parsed = url::Url::parse(url).map_err(network)?;
        let mut req = agent()?.get(url).set("Accept", accept);
        if github_api(&parsed) {
            if let Some(key) = token.map(str::trim).filter(|s| !s.is_empty()) {
                if key.len() > 512 || !key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') {
                    return Err(AppError::new("UPDATE_ACCESS", "访问令牌格式无效"));
                }
                // ureq drops Authorization on redirects, including signed asset URLs.
                req = req.set("Authorization", &format!("Bearer {key}"));
            }
        }
        req.call().map_err(|e| match e {
            ureq::Error::Status(401 | 404, _) if github_api(&parsed) => AppError::new("UPDATE_ACCESS", "发布仓库需要读取权限"),
            ureq::Error::Status(403 | 429, _) => AppError::new("UPDATE_LIMIT", "请求被限制或读取权限不足"),
            ureq::Error::Status(407, _) => AppError::new("UPDATE_PROXY", "代理服务器要求身份验证"),
            _ => network(e),
        })
    }

    fn feed(url: &str, token: Option<&str>, mirror: Option<&url::Url>) -> Result<serde_json::Value, AppError> {
        let github = mirror.is_none();
        let accept = if github { "application/vnd.github+json" } else { "application/json" };
        let response = request(url, accept, if github { token } else { None })?;
        let mut data: serde_json::Value = serde_json::from_reader(response.into_reader().take(4 * 1024 * 1024)).map_err(network)?;
        let releases = data.as_array_mut().ok_or_else(|| AppError::new("UPDATE_SOURCE", "无效的版本清单"))?;
        for release in releases {
            if let Some(site) = mirror {
                release["html_url"] = site.join("index.html").map_err(network)?.to_string().into();
            }
            if let Some(assets) = release["assets"].as_array_mut() {
                for asset in assets {
                    if github && token.is_some() {
                        if let Some(api) = asset["url"].as_str().and_then(|s| url::Url::parse(s).ok()).filter(github_api) {
                            asset["browser_download_url"] = api.to_string().into();
                        }
                    }
                    if let (Some(site), Some(path)) = (mirror, asset["browser_download_url"].as_str()) {
                        asset["browser_download_url"] = site.join(path).map_err(network)?.to_string().into();
                    }
                    if !asset["browser_download_url"].as_str().is_some_and(|s| trusted_asset(s, mirror)) {
                        asset["browser_download_url"] = serde_json::Value::Null;
                    }
                }
            }
        }
        Ok(data)
    }

    pub fn check(token: Option<&str>) -> Result<(UpdateCheck, Option<Candidate>), AppError> {
        let token = token.map(str::trim).filter(|s| !s.is_empty());
        let releases = feed(RELEASES_URL, token, None).or_else(|err| {
            let Ok(site) = std::env::var("CS2_TACTICS_UPDATE_MIRROR") else { return Err(err); };
            let site = mirror_url(&site)?;
            feed(site.as_str(), None, Some(&site))
        })?;
        Ok(check_from(&releases, current_version()))
    }

    /// Stream `url` to `dest`, returning its SHA-256. Calls `progress` at most ~10/s.
    pub fn download(url: &str, dest: &Path, token: Option<&str>, mut progress: impl FnMut(u64, Option<u64>)) -> Result<String, AppError> {
        let response = request(url, "application/octet-stream", token)?;
        let total = response.header("Content-Length").and_then(|v| v.parse::<u64>().ok());
        let mut reader = response.into_reader();
        let mut file = std::fs::File::create(dest).map_err(|e| AppError::new("STORAGE", &e.to_string()))?;
        let mut hasher = Sha256::new();
        let mut buffer = vec![0u8; 64 * 1024];
        let (mut downloaded, mut last) = (0u64, Instant::now() - Duration::from_secs(1));
        loop {
            let n = reader.read(&mut buffer).map_err(network)?;
            if n == 0 { break; }
            file.write_all(&buffer[..n]).map_err(|e| AppError::new("STORAGE", &e.to_string()))?;
            hasher.update(&buffer[..n]);
            downloaded += n as u64;
            if last.elapsed() >= Duration::from_millis(100) { progress(downloaded, total); last = Instant::now(); }
        }
        file.sync_all().map_err(|e| AppError::new("STORAGE", &e.to_string()))?;
        progress(downloaded, total);
        Ok(hasher.finalize().iter().map(|b| format!("{b:02x}")).collect())
    }

    /// Download and verify the installer; returns its final path.
    pub fn fetch_installer(candidate: &Candidate, token: Option<&str>, progress: impl FnMut(u64, Option<u64>)) -> Result<PathBuf, AppError> {
        let dir = std::env::temp_dir().join("cs2-tactics-update");
        std::fs::create_dir_all(&dir).map_err(|e| AppError::new("STORAGE", &e.to_string()))?;
        let mut sums = String::new();
        request(&candidate.sums_url, "application/octet-stream", token)?.into_reader().take(1024 * 1024).read_to_string(&mut sums).map_err(network)?;
        let expected = find_checksum(&sums, &candidate.release.asset_name)
            .ok_or_else(|| AppError::new("UPDATE_NO_ASSET", "校验文件中没有该安装包的哈希"))?;
        let final_path = dir.join(&candidate.release.asset_name);
        let part = dir.join(format!("{}.part", candidate.release.asset_name));
        let _ = std::fs::remove_file(&part);
        let actual = match download(&candidate.installer_url, &part, token, progress) {
            Ok(hash) => hash,
            Err(e) => { let _ = std::fs::remove_file(&part); return Err(e); }
        };
        if actual != expected {
            let _ = std::fs::remove_file(&part);
            return Err(AppError::new("UPDATE_CHECKSUM", "安装包校验失败（SHA-256 不一致），已删除下载文件"));
        }
        let _ = std::fs::remove_file(&final_path);
        std::fs::rename(&part, &final_path).map_err(|e| { let _ = std::fs::remove_file(&part); AppError::new("STORAGE", &e.to_string()) })?;
        Ok(final_path)
    }

    pub fn launch_installer(path: &Path) -> Result<(), AppError> {
        std::process::Command::new(path).args(["/P", "/R", "/UPDATE"]).spawn()
            .map(|_| ())
            .map_err(|e| AppError::new("UPDATE_LAUNCH", &format!("无法启动安装程序：{e}")))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn asset(name: &str) -> serde_json::Value {
        json!({"name": name, "size": 1234, "browser_download_url": format!("https://example.invalid/{name}")})
    }
    fn release(tag: &str, draft: bool, assets: &[&str]) -> serde_json::Value {
        json!({"tag_name": tag, "name": format!("Release {tag}"), "body": "notes", "draft": draft, "prerelease": tag.contains('-'),
               "published_at": "2026-01-01T00:00:00Z", "html_url": format!("https://example.invalid/{tag}"),
               "assets": assets.iter().map(|a| asset(a)).collect::<Vec<_>>()})
    }

    #[test]
    fn versions_compare_numerically() {
        assert!(is_newer("0.10.0", "0.9.0"));
        assert!(is_newer("1.0.0", "0.99.99"));
        assert!(!is_newer("0.3.0", "0.3.0"));
        assert!(!is_newer("0.2.9", "0.3.0"));
        assert_eq!(parse_version("0.3"), None);
        assert_eq!(parse_version("0.3.0.1"), None);
        assert_eq!(parse_version("0.3.x"), None);
        assert_eq!(installer_version("cs-tactics_0.3.0_x64-setup.exe"), Some((0, 3, 0)));
        assert_eq!(installer_version("cs-tactics_0.3.0_x64_en-US.msi"), None);
    }

    #[test]
    fn picks_highest_non_draft_release_with_checksums() {
        let releases = json!([
            release("v0.9.0", false, &["cs-tactics_0.9.0_x64-setup.exe", SUMS_ASSET]),
            release("v0.11.0", true, &["cs-tactics_0.11.0_x64-setup.exe", SUMS_ASSET]),
            release("v0.12.0", false, &["cs-tactics_0.12.0_x64-setup.exe"]),
            release("v0.10.0-preview.1", false, &["cs-tactics_0.10.0_x64-setup.exe", SUMS_ASSET, "other.zip"]),
        ]);
        let c = latest_candidate(&releases).unwrap();
        assert_eq!(c.release.version, "0.10.0");
        assert_eq!(c.release.tag, "v0.10.0-preview.1");
        assert_eq!(c.release.asset_size, 1234);
        assert!(c.sums_url.ends_with(SUMS_ASSET));
        let (check, _) = check_from(&releases, "0.9.0");
        assert!(check.available);
        let (check, _) = check_from(&releases, "0.10.0");
        assert!(!check.available);
        assert_eq!(check.latest.unwrap().version, "0.10.0");
        let (check, cand) = check_from(&json!([]), "0.3.0");
        assert!(!check.available && check.latest.is_none() && cand.is_none());
        assert!(latest_candidate(&json!({"message": "rate limited"})).is_none());
    }

    #[test]
    fn checksum_lines_tolerate_formats() {
        let h = "a".repeat(64);
        let u = "B".repeat(64);
        let sums = format!("{h}  other.exe\n{u} *cs-tactics_0.3.0_x64-setup.exe\r\nbad line\n");
        assert_eq!(find_checksum(&sums, "cs-tactics_0.3.0_x64-setup.exe"), Some("b".repeat(64)));
        assert_eq!(find_checksum(&format!("{h} x.exe"), "x.exe"), Some(h.clone()));
        assert_eq!(find_checksum(&format!("{h}  x.exe"), "y.exe"), None);
        assert_eq!(find_checksum("abc  x.exe", "x.exe"), None);
    }

    #[test]
    fn snapshot_names_and_pruning() {
        assert_eq!(utc_stamp(0), "19700101-000000");
        assert_eq!(utc_stamp(1_709_210_096), "20240229-123456");
        assert_eq!(snapshot_file_name(0, "0.3.0"), "19700101-000000-v0.3.0.sqlite");
        let dir = std::env::temp_dir().join(format!("cs2-prune-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        for i in 0..8 { std::fs::write(dir.join(snapshot_file_name(i * 100, "0.3.0")), b"x").unwrap(); }
        std::fs::write(dir.join("keep.txt"), b"x").unwrap();
        prune_snapshots(&dir, 5).unwrap();
        let mut left: Vec<_> = std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
        left.sort();
        assert_eq!(left.len(), 6);
        assert_eq!(left[0], snapshot_file_name(300, "0.3.0"));
        assert!(left.contains(&"keep.txt".to_owned()));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
