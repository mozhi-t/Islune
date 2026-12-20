pub mod installer;
pub mod manager;
pub mod manifest;
pub mod permissions;
pub mod publisher;
pub mod registry;
pub mod runtime;
pub mod search;

pub use manager::PluginManager;

#[cfg(test)]
mod tests;
