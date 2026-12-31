//! Validation of user changes, without rewriting legacy references.
use crate::domain::model::VideoRef;
use super::AppError;

pub(super) fn validate_changed_video(before: Option<&VideoRef>, after: Option<&VideoRef>) -> Result<(), AppError> {
    let Some(v) = after else { return Ok(()) };
    let old_url = before.and_then(|old| old.url.as_ref());
    if v.url.as_ref() != old_url {
        if let Some(value) = &v.url {
            let parsed = url::Url::parse(value).map_err(|_| AppError::new("INVALID_INPUT", "Video URL must be an http or https URL"))?;
            if !["http", "https"].contains(&parsed.scheme()) || parsed.host_str().is_none() {
                return Err(AppError::new("INVALID_INPUT", "Video URL must be an http or https URL"));
            }
        }
    }
    let times_changed = before.is_none() || before.is_some_and(|old| old.start != v.start || old.end != v.end);
    if times_changed {
        if [v.start, v.end].into_iter().flatten().any(|n| !n.is_finite() || n < 0.0) {
            return Err(AppError::new("INVALID_INPUT", "Video time must be finite nonnegative seconds"));
        }
        if let (Some(start), Some(end)) = (v.start, v.end) {
            if end < start { return Err(AppError::new("INVALID_INPUT", "Video end cannot precede start")); }
        }
    }
    Ok(())
}
