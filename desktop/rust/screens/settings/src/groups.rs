//! The groups and sections of the settings, and the address of each. They are those of the web app, in
//! `web/src/components/settings/groups.tsx`, as far as this app has something to set there.

use gpui::{AnyView, App, Window};
use keating_kit::Glyph;

use crate::{
    account, developer, getting_around, health, interface, jobs, memory, offline, privacy, profile, providers,
    rows::{ROWS, Setting},
    sound, teaching, web_search, your_data,
};

pub struct Group {
    pub id: &'static str,
    pub title: &'static str,
    pub glyph: Glyph,
    pub summary: &'static str,
    pub sections: &'static [Section],
}

pub struct Section {
    pub id: &'static str,
    pub title: &'static str,
    /// Other names in an address, most of them from older versions of the web app.
    pub aliases: &'static [&'static str],
    /// More words that lead here from the search.
    pub keywords: &'static str,
    pub open: fn(&mut Window, &mut App) -> AnyView,
    /// What needs attention, in a few words beside the title.
    pub status: Option<fn(&App) -> Option<String>>,
}

pub static GROUPS: &[Group] = &[INTERFACE, LEARNING, MODELS, DATA];

const INTERFACE: Group = Group {
    id: "interface",
    title: "Interface",
    glyph: Glyph::Gear,
    summary: "Display, motion and sound",
    sections: &[
        Section {
            id: "display",
            title: "Display and reading",
            aliases: &["app", "appearance"],
            keywords: "",
            open: interface::display,
            status: None,
        },
        Section {
            id: "motion",
            title: "Motion and effects",
            aliases: &[],
            keywords: "",
            open: interface::motion,
            status: None,
        },
        Section { id: "sound", title: "Sound", aliases: &[], keywords: "", open: sound::open, status: None },
        Section {
            id: "getting-around",
            title: "Getting around",
            aliases: &["start"],
            keywords: "",
            open: getting_around::open,
            status: None,
        },
    ],
};

const LEARNING: Group = Group {
    id: "learning",
    title: "Learning",
    glyph: Glyph::Bulb,
    summary: "Profile and teaching",
    sections: &[
        Section {
            id: "profile",
            title: "Your profile",
            aliases: &[
                "profile-identity",
                "profile-language",
                "profile-context",
                "profile-goals",
                "profile-pedagogy",
                "profile-accessibility",
                "profile-notes",
            ],
            keywords: "identity language accessibility goals notes",
            open: profile::open,
            status: None,
        },
        Section {
            id: "teaching",
            title: "Teaching",
            aliases: &["persona"],
            keywords: "teacher persona",
            open: teaching::open,
            status: None,
        },
        Section {
            id: "recall",
            title: "What Keating remembers",
            aliases: &["local-recall", "decision-policies", "predictions", "remembered-notes", "remembered-topics"],
            keywords: "recall memory notes topics forget delete history",
            open: memory::open,
            status: None,
        },
    ],
};

const MODELS: Group = Group {
    id: "models",
    title: "Models and connections",
    glyph: Glyph::Chip,
    summary: "Models, accounts and sources",
    sections: &[
        Section {
            id: "jobs",
            title: "Models for each job",
            aliases: &["model-roles", "your-models"],
            keywords: "",
            open: jobs::open,
            status: None,
        },
        Section {
            id: "providers",
            title: "Providers and keys",
            aliases: &[],
            keywords: "",
            open: providers::open,
            status: None,
        },
        Section { id: "account", title: "Your account", aliases: &[], keywords: "", open: account::open, status: None },
        Section {
            id: "offline",
            title: "Offline tutor",
            aliases: &["offline-tutor"],
            keywords: "download model without internet connection private pause resume remove MiniCPM Gemma Bonsai",
            open: offline::open,
            status: None,
        },
        Section {
            id: "web-search",
            title: "Web search",
            aliases: &[],
            keywords: "",
            open: web_search::open,
            status: None,
        },
    ],
};

const DATA: Group = Group {
    id: "data",
    title: "Data and support",
    glyph: Glyph::Lock,
    summary: "Privacy, exports and health",
    sections: &[
        Section {
            id: "privacy",
            title: "What leaves this device",
            aliases: &[
                "ui-share",
                "ui-privacy",
                "app-privacy",
                "app-share",
                "app-ui-share",
                "app-ui-privacy",
                "extraction-privacy",
            ],
            keywords: "Appearance & Privacy",
            open: privacy::open,
            status: None,
        },
        Section {
            id: "your-data",
            title: "Your data",
            aliases: &[],
            keywords: "Diagnostics export import backups",
            open: your_data::open,
            status: None,
        },
        Section {
            id: "health",
            title: "Health",
            aliases: &["diagnostics"],
            keywords: "Diagnostics health checks report",
            open: health::open,
            status: None,
        },
        Section {
            id: "developer",
            title: "Developer tools",
            aliases: &["developer-tools", "diagnostics-developer", "app-developer", "interface-use"],
            keywords: "Diagnostics Developer chat details",
            open: developer::open,
            status: None,
        },
    ],
};

/// Where an address leads.
#[derive(Clone)]
pub struct Destination {
    pub group: &'static Group,
    pub section: &'static Section,
    /// The setting or the part of the section that was asked for.
    pub part: Option<String>,
}

impl Destination {
    /// The address that leads here again.
    pub fn address(&self) -> String {
        format!("{}.{}", self.group.id, self.section.id)
    }

    pub fn is(&self, other: &Self) -> bool {
        std::ptr::eq(self.section, other.section)
    }
}

/// Every section, with its group.
pub fn sections() -> impl Iterator<Item = (&'static Group, &'static Section)> {
    GROUPS.iter().flat_map(|group| group.sections.iter().map(move |section| (group, section)))
}

fn of_setting(setting: &Setting) -> Option<(&'static Group, &'static Section)> {
    sections().find(|(_, section)| section.id == setting.section)
}

/// Finds the section for an address: `group.section`, `group-section`, the name of a section or one of its older
/// names, or the name of a single setting. An address that nobody knows leads to the first section of its group.
pub fn resolve(address: &str) -> Destination {
    let prefix = address.split(['.', '-']).next().unwrap_or_default();
    let prefix = GROUPS.iter().find(|group| group.id == prefix);
    let name = match (address.split_once('.'), prefix) {
        (Some((_, name)), _) => name,
        (None, Some(group)) => {
            address.strip_prefix(group.id).and_then(|rest| rest.strip_prefix('-')).unwrap_or(address)
        }
        (None, None) => address,
    };
    let known = sections().find_map(|(group, section)| {
        let is_alias = section.aliases.contains(&name);
        (section.id == name || is_alias).then(|| Destination {
            group,
            section,
            part: is_alias.then(|| name.to_owned()),
        })
    });
    let of_row = || {
        let setting = ROWS.iter().find(|setting| setting.id == address || setting.id == name)?;
        let (group, section) = of_setting(setting)?;
        Some(Destination { group, section, part: Some(setting.id.to_owned()) })
    };
    known.or_else(of_row).unwrap_or_else(|| {
        let group = prefix.unwrap_or(&GROUPS[0]);
        Destination { group, section: &group.sections[0], part: None }
    })
}

/// Something that the search found.
pub struct Found {
    pub label: &'static str,
    /// Where the choice is kept, or whom it is about.
    pub scope: &'static str,
    pub path: String,
    pub to: Destination,
}

/// Finds settings by what somebody would call them: every word must be somewhere in the name, the explanation, the
/// place or the further words of a setting.
pub fn search(query: &str) -> Vec<Found> {
    let words: Vec<_> = query.split_whitespace().map(str::to_lowercase).collect();
    if words.is_empty() {
        return Vec::new();
    }
    let is_found = |texts: &[&str]| {
        let text = texts.join(" ").to_lowercase();
        words.iter().all(|word| text.contains(word))
    };
    let path = |group: &Group, section: &Section| format!("{} › {}", group.title, section.title);
    let settings = ROWS.iter().filter_map(|setting| {
        let (group, section) = of_setting(setting)?;
        let path = path(group, section);
        is_found(&[setting.label, setting.help, &path, setting.keywords]).then(|| Found {
            label: setting.label,
            scope: setting.scope,
            path,
            to: Destination { group, section, part: Some(setting.id.to_owned()) },
        })
    });
    let whole = sections().filter_map(|(group, section)| {
        let path = path(group, section);
        is_found(&[section.title, group.summary, &path, section.keywords]).then(|| Found {
            label: section.title,
            scope: "",
            path: group.title.to_owned(),
            to: Destination { group, section, part: None },
        })
    });
    settings.chain(whole).collect()
}
