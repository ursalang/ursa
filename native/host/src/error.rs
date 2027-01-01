// Errors that a program reports to its user.
// © Reuben Thomas 2027
// Released under the GPL version 3, or (at your option) any later version.

use std::{error, fmt};

// This corresponds to `ArkNativeError' in src/ark/error.ts.
#[derive(Debug)]
pub struct UrsaError(String);

pub type Result<T> = std::result::Result<T, UrsaError>;

impl UrsaError {
    pub fn new(message: impl Into<String>) -> Self {
        UrsaError(message.into())
    }
}

impl fmt::Display for UrsaError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl error::Error for UrsaError {}

pub fn fail<T>(message: impl Into<String>) -> Result<T> {
    Err(UrsaError::new(message))
}
