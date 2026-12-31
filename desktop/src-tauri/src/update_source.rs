//! Trusted update locations, independent of the client and installer.
use crate::application::AppError;
use url::Url;

const API_PATH: &str = "/repos/Stuberry/cs-tactics/";

pub(crate) fn github_api(url: &Url) -> bool {
    url.scheme() == "https" && url.host_str() == Some("api.github.com") && url.port().is_none()
        && url.username().is_empty() && url.password().is_none() && url.path().starts_with(API_PATH)
}

pub(crate) fn trusted_asset(url: &str, mirror: Option<&Url>) -> bool {
    let Ok(url) = Url::parse(url) else { return false };
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() { return false; }
    if let Some(server) = mirror { return url.origin() == server.origin(); }
    github_api(&url) || (url.host_str() == Some("github.com") && url.port().is_none()
        && url.path().starts_with("/Stuberry/cs-tactics/releases/download/"))
}

// Explicit configuration only. Never guess the owner of a public mirror.
pub(crate) fn mirror_url(input: &str) -> Result<Url, AppError> {
    Url::parse(input.trim()).ok().filter(|u| u.scheme() == "https" && u.has_host() &&
        u.username().is_empty() && u.password().is_none() && u.fragment().is_none() && u.query().is_none()
        && u.path().ends_with("/releases.json") && u.host_str() != Some("api.github.com"))
        .ok_or_else(|| AppError::new("UPDATE_SOURCE", "更新站须使用 HTTPS 并指向 releases.json"))
}

pub(crate) fn windows_https_proxy(raw: &str) -> Option<String> {
    let entries = raw.split(';').map(str::trim).filter(|s| !s.is_empty());
    let (mut common, mut http, mut https) = (None, None, None);
    for entry in entries {
        match entry.split_once('=') {
            Some((scheme, value)) if scheme.trim().eq_ignore_ascii_case("https") => https = Some(value.trim()),
            Some((scheme, value)) if scheme.trim().eq_ignore_ascii_case("http") => http = Some(value.trim()),
            None => common = Some(entry),
            _ => {}
        }
    }
    let target = https.or(common).or(http)?.trim();
    if target.is_empty() { return None; }
    Some(if target.contains("://") { target.to_owned() } else { format!("http://{target}") })
}

#[cfg(windows)]
pub(crate) fn system_proxy() -> Option<String> {
    use winreg::{RegKey, enums::HKEY_CURRENT_USER};
    let settings = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(r"Software\Microsoft\Windows\CurrentVersion\Internet Settings").ok()?;
    if settings.get_value::<u32, _>("ProxyEnable").ok()? == 0 { return None; }
    windows_https_proxy(&settings.get_value::<String, _>("ProxyServer").ok()?)
}

#[cfg(not(windows))]
pub(crate) fn system_proxy() -> Option<String> { None }

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn parses_windows_proxy_profiles() {
        assert_eq!(windows_https_proxy("127.0.0.1:7890").as_deref(), Some("http://127.0.0.1:7890"));
        assert_eq!(windows_https_proxy("http=localhost:8080; HTTPS=127.0.0.1:8811;ftp=example.org:400").as_deref(), Some("http://127.0.0.1:8811"));
        assert_eq!(windows_https_proxy("https=http://[::1]:7890").as_deref(), Some("http://[::1]:7890"));
        assert!(windows_https_proxy("ftp=localhost:80").is_none());
    }
    #[test]
    fn secrets_and_assets_are_origin_scoped() {
        assert!(github_api(&Url::parse(crate::updater::RELEASES_URL).unwrap()));
        for bad in ["https://api.github.com.attacker.invalid/repos/Stuberry/cs-tactics/releases",
            "https://api.github.com/repos/other/repo/releases", "http://api.github.com/repos/Stuberry/cs-tactics/releases"] {
            assert!(!github_api(&Url::parse(bad).unwrap()));
        }
        let site = mirror_url("https://updates.example.org/cs2/releases.json").unwrap();
        assert!(trusted_asset("https://updates.example.org/cs2/app.exe", Some(&site)));
        assert!(!trusted_asset("https://other.invalid/app.exe", Some(&site)));
        assert!(mirror_url("http://updates.example.org/releases.json").is_err());
        assert!(mirror_url("https://user@updates.example.org/releases.json").is_err());
    }
}
