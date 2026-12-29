//! What a page may use of the computer: the camera and the microphone, and only
//! for the app's own page. The screen never.

use crate::navigation::Origin;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Media {
    Audio,
    Video,
    Unknown,
}

#[derive(Debug, Clone, Default)]
pub struct PermissionRequest<'a> {
    /// Asked by the window's own page, not by a page the shell does not know.
    pub own_window: bool,
    pub main_frame: bool,
    /// The kind of permission: only `media` can be allowed.
    pub permission: &'a str,
    /// Who asks, as an address or an origin.
    pub origin: Option<&'a str>,
    pub media: &'a [Media],
}

pub fn is_allowed(request: &PermissionRequest<'_>, app: &Origin) -> bool {
    request.own_window
        && request.main_frame
        && request.permission == "media"
        && request.origin.is_some_and(|origin| app.is_app(origin))
        && !request.media.is_empty()
        && request.media.iter().all(|kind| matches!(kind, Media::Audio | Media::Video))
}
