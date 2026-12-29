#!/bin/sh
# Builds the app into out/keating. Needs clang, the Blood toolchain named in package.blood, and the
# development files of GTK 3, WebKitGTK 4.1 and libsecret.
# build.sh [--dev]   --dev keeps the checks and names of a debug build and takes less time.
set -eu
cd "$(dirname "$0")/.."
mkdir -p build out
compile() { clang -O2 -fPIC -Wall -Wextra -Wno-unused-parameter -Werror -c "native/$1.c" -o "build/$1.o" $(pkg-config --cflags "$2"); }
compile window_gtk "gtk+-3.0 webkit2gtk-4.1"
compile keyring_secret_service libsecret-1
rm -f build/libkeatingnative.a
llvm-ar rcs build/libkeatingnative.a build/window_gtk.o build/keyring_secret_service.o
blood check
blood build "$@" -o out/keating
