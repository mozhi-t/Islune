pub mod installer;
pub mod manager;
pub mod manifest;
pub mod official;
pub mod permissions;
pub mod registry;
pub mod runtime;
pub mod search;

pub use manager::PluginManager;

#[cfg(test)]
mod tests;
