pub mod media_refs;
pub mod model;
pub mod rules;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DomainError {
    pub code: String,
    pub message: String,
    pub path: Option<String>,
}
impl DomainError {
    pub fn new(code: &str, message: &str) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            path: None,
        }
    }
}
