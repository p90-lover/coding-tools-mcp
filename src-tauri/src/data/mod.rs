mod migrate;
mod model;
mod run_archive;
mod staged_write;
mod store;
pub mod workspace_edit;

pub use model::{AppData, OAuthRefreshTokenRecord};
pub use store::DataStore;

#[cfg(test)]
pub(crate) use migrate::shared_http_test_guard;
#[cfg(test)]
pub(crate) use migrate::{current_test_file, with_test_file};

#[cfg(test)]
pub(crate) fn test_data_file_path() -> Option<std::path::PathBuf> {
    migrate::data_file_path().ok()
}
