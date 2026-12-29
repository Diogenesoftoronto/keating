#!/bin/sh
# Builds the app into out/keating. Needs clang, the Blood toolchain named in package.blood, and the
# development files of GTK 3 and WebKitGTK 4.1.
# build.sh [--dev]   --dev keeps the checks and names of a debug build and takes less time.
set -eu
cd "$(dirname "$0")/.."
mkdir -p build out
clang -O2 -fPIC -Wall -Wextra -Wno-unused-parameter -Werror -c native/window_gtk.c -o build/window.o $(pkg-config --cflags gtk+-3.0 webkit2gtk-4.1)
rm -f build/libkeatingnative.a
llvm-ar rcs build/libkeatingnative.a build/window.o
blood check
blood build "$@" -o out/keating
