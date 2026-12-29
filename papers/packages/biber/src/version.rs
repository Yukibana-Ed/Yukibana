//! Which biber release to behave like. Papers supports TeX Live 2020 to
//! 2026, whose biber/biblatex pairs are:
//!
//! | TL   | biber | biblatex | .bcf |
//! |------|-------|----------|------|
//! | 2020 | 2.16  | 3.16     | 3.7  |
//! | 2021 | 2.17  | 3.17     | 3.8  |
//! | 2022 | 2.19  | 3.19     | 3.10 |
//! | 2023 | 2.19  | 3.19     | 3.10 |
//! | 2024 | 2.20  | 3.20     | 3.11 |
//! | 2025 | 2.21  | 3.21     | 3.11 |
//! | 2026 | 2.24  | 3.23     | 3.11 |
//!
//! Every behaviour difference between releases is a method on
//! [`BiberVersion`], so callers never compare versions themselves. Only 2.24
//! is implemented today; the others select it with their known differences
//! listed in ARCHITECTURE.md ("Version switching").

/// A biber release.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum BiberVersion {
    V2_16,
    V2_17,
    V2_19,
    V2_20,
    V2_21,
    V2_24,
}

impl BiberVersion {
    /// The release paired with a biblatex version (the .bcf's
    /// `bltxversion`), falling back to the .bcf format version. Unknown or
    /// newer versions give the newest release.
    pub fn from_bcf(bcf_version: &str, bltx_version: &str) -> BiberVersion {
        match bltx_version {
            "3.16" => return BiberVersion::V2_16,
            "3.17" => return BiberVersion::V2_17,
            "3.18" | "3.19" => return BiberVersion::V2_19,
            "3.20" => return BiberVersion::V2_20,
            "3.21" => return BiberVersion::V2_21,
            _ => {}
        }
        match bcf_version {
            "3.7" => BiberVersion::V2_16,
            "3.8" => BiberVersion::V2_17,
            "3.9" | "3.10" => BiberVersion::V2_19,
            _ => BiberVersion::V2_24,
        }
    }

    /// The release asked for by name (`--biber-version 2.19`), if known.
    pub fn parse(s: &str) -> Option<BiberVersion> {
        Some(match s {
            "2.16" => BiberVersion::V2_16,
            "2.17" => BiberVersion::V2_17,
            "2.19" => BiberVersion::V2_19,
            "2.20" => BiberVersion::V2_20,
            "2.21" => BiberVersion::V2_21,
            "2.24" => BiberVersion::V2_24,
            _ => return None,
        })
    }

    /// The version string biber reports.
    pub fn as_str(self) -> &'static str {
        match self {
            BiberVersion::V2_16 => "2.16",
            BiberVersion::V2_17 => "2.17",
            BiberVersion::V2_19 => "2.19",
            BiberVersion::V2_20 => "2.20",
            BiberVersion::V2_21 => "2.21",
            BiberVersion::V2_24 => "2.24",
        }
    }

    /// The .bcf format version this release requires (`$BCF_VERSION`).
    pub fn bcf_version(self) -> &'static str {
        match self {
            BiberVersion::V2_16 => "3.7",
            BiberVersion::V2_17 => "3.8",
            BiberVersion::V2_19 => "3.10",
            _ => "3.11",
        }
    }

    /// The .bbl format version written in the header (`$BBL_VERSION`).
    pub fn bbl_version(self) -> &'static str {
        "3.3"
    }
}
