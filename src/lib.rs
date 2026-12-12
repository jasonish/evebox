// SPDX-FileCopyrightText: (C) 2020 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

pub mod cli;
pub mod logger;
pub mod server;
pub mod version;

mod agent;
mod bookmark;
mod cert;
mod config;
mod datetime;
mod duration;
mod elastic;
mod error;
mod eve;
mod eventrepo;
mod file;
mod geoip;
mod importer;
mod path;
mod pcap;
mod prelude;
mod queryparser;
mod resource;
mod rules;
mod sqlite;
mod util;

#[macro_use]
extern crate lazy_static;

#[macro_use]
extern crate anyhow;

#[macro_use]
extern crate serde_json;

/// Install EveBox's TLS provider before reqwest or rustls builds a config.
/// Keep the process-wide choice explicit even if dependencies enable another
/// provider. Concurrent callers use whichever provider was installed first.
pub fn init_tls_provider() -> &'static std::sync::Arc<rustls::crypto::CryptoProvider> {
    use rustls::crypto::CryptoProvider;

    if let Some(provider) = CryptoProvider::get_default() {
        return provider;
    }
    #[expect(
        deprecated,
        reason = "EveBox selects ring on all its build targets; it does not provide post-quantum key exchange"
    )]
    let _ = rustls::crypto::ring::default_provider().install_default();
    CryptoProvider::get_default().expect("a TLS provider has been installed")
}

lazy_static! {
    /// Environment variable to enable query logging.
    static ref LOG_QUERIES: bool = std::env::var("EVEBOX_LOG_QUERIES").is_ok();

    /// Environment variable to enable logging of query plans.
    static ref LOG_QUERY_PLAN: bool = std::env::var("EVEBOX_LOG_QUERY_PLAN").is_ok();
}
