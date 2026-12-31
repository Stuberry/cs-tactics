//! Pure device-host transport contract, independent of desktop runtime.
#[derive(serde::Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct StartupStatus { pub ready: bool, pub error: Option<String>, pub path: Option<String>, pub warning: Option<String> }

/// User-selected empty directory, or a new directory under an existing parent.
#[derive(Debug, serde::Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct CreateStartupLibraryInput {
    pub target_path: String,
    pub remember: bool,
}

#[derive(Debug, serde::Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct RestoreStartupLibraryInput {
    pub backup_path: String,
    pub target_path: String,
    pub remember: bool,
}

/// Device action only: opening a URL never changes a stored video reference.
pub fn browser_url(raw: &str) -> Result<String, crate::application::AppError> {
    let parsed = url::Url::parse(raw)
        .map_err(|_| crate::application::AppError::new("INVALID_INPUT", "Invalid browser URL"))?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
        return Err(crate::application::AppError::new("INVALID_INPUT", "Only http and https URLs can be opened"));
    }
    Ok(parsed.into())
}

#[cfg(test)]
mod browser_url_tests {
    #[test]
    fn browser_urls_keep_video_time_parameters_and_reject_other_schemes() {
        for raw in ["https://www.youtube.com/watch?v=abc&t=83s", "https://example.org/video#t=12.5", "http://example.org/?start=3&end=9"] {
            assert_eq!(super::browser_url(raw).unwrap(), raw);
        }
        for raw in ["javascript:alert(1)", "file:///tmp/video.mp4", "data:text/html,hello", "mailto:user@example.org", "https://", "relative/video"] {
            assert_eq!(super::browser_url(raw).unwrap_err().code, "INVALID_INPUT");
        }
    }
}
