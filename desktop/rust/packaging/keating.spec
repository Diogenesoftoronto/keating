# desktop/scripts/package-rust.mjs fills this in. Everything is built already: rpm only packs it.
%global __os_install_post %{nil}
%global debug_package %{nil}
%global _build_id_links none
%global _binary_payload w@LEVEL@.zstdio
# The same content gives the same file, whenever and wherever it is packed.
%global _buildhost localhost
%global use_source_date_epoch_as_buildtime 1
%global clamp_mtime_to_source_date_epoch 1
# The libraries in the package are for Keating alone.
%global __provides_exclude_from ^/opt/
%global __requires_exclude ^(@OWN@)

Name: keating-desktop-rust
Version: @VERSION@
Release: 1
Summary: Learn through conversation, practice, and feedback
License: MPL-2.0
URL: https://keating.help
# Keating opens these while it runs, so rpm does not find them by itself as it does the others.
Requires: libvulkan.so.1()(64bit)
Requires: libwayland-client.so.0()(64bit)
Requires: xdg-utils
Recommends: mesa-vulkan-drivers
Recommends: xdg-desktop-portal

%description
Keating teaches in a conversation. It asks you questions, gives you exercises,
and brings back what you are about to forget. You choose the model that
teaches, and your lessons are kept on your computer.

This edition is written in Rust and has no web browser inside. It opens the
same lessons as the other Keating for the desktop.

%install
mkdir -p %{buildroot}
cp -a "@ROOT@"/. %{buildroot}

%files
%defattr(-,root,root,-)
/opt/keating-rust
/usr/bin/keating-rust
/usr/share/applications/help.keating.desktop.native.desktop
/usr/share/icons/hicolor/*/apps/help.keating.desktop.native.png
/usr/share/metainfo/help.keating.desktop.native.metainfo.xml
