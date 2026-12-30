#!/bin/sh
# Builds the app into out/keating. Needs clang 19 or newer, the Blood toolchain named in package.blood, and the
# development files of GTK 4, fontconfig, libsecret and libcurl.
# build.sh [--dev]   --dev keeps the checks and names of a debug build and takes less time.
set -eu
cd "$(dirname "$0")/.."
mkdir -p build out
compile() { clang -std=gnu23 -O2 -fPIC -Wall -Wextra -Wno-unused-parameter -Werror -c "native/$1.c" -o "build/$1.o" $(pkg-config --cflags $2); }
compile window_gtk "gtk4 fontconfig"
compile code_gtk gtk4
compile keyring_secret_service libsecret-1
compile net_curl libcurl
rm -f build/libkeatingnative.a
llvm-ar rcs build/libkeatingnative.a build/window_gtk.o build/code_gtk.o build/keyring_secret_service.o build/net_curl.o
blood check
blood build "$@" -o out/keating
