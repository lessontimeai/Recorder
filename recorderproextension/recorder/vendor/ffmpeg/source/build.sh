#!/usr/bin/env bash
# RecorderPro LGPL converter recipe, 2026-09-13. This build script is MIT licensed;
# see ../COPYING.ffmpeg-wasm for the MIT terms used by its upstream bindings.
set -euo pipefail

source_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
output_dir=$(realpath -m -- "${1:-$source_dir/../rebuilt}")
build_dir=$(mktemp -d "${TMPDIR:-/tmp}/recorder-ffmpeg-build.XXXXXX")
printf 'Build directory: %s\n' "$build_dir"
command -v emcc >/dev/null || { echo 'Activate Emscripten 3.1.40 first (see README.md).' >&2; exit 1; }
emcc --version
mkdir -p "$output_dir"
tar -xf "$source_dir/ffmpeg-5.1.10.tar.xz" -C "$build_dir"
cd "$build_dir/ffmpeg-5.1.10"
patch --batch --fuzz=0 -p1 -i "$source_dir/wasm.patch"

emconfigure ./configure \
    --target-os=none --arch=x86_32 --enable-cross-compile \
    --disable-asm --disable-stripping --disable-programs --disable-doc \
    --disable-debug --disable-runtime-cpudetect --disable-autodetect \
    --disable-pthreads --disable-w32threads --disable-os2threads \
    --disable-gpl --disable-nonfree --disable-version3 \
    --disable-network --disable-avdevice --disable-postproc --disable-swscale \
    --disable-everything \
    --enable-decoder=h264,aac,opus --enable-encoder=aac \
    --enable-parser=h264,aac,opus --enable-demuxer=mov --enable-muxer=mp4 \
    --enable-protocol=file --enable-filter=aresample,aformat,anull \
    --enable-bsf=aac_adtstoasc \
    --nm=emnm --ar=emar --ranlib=emranlib --cc=emcc --cxx=em++ \
    --objcc=emcc --dep-cc=emcc --extra-cflags='-O3' --extra-cxxflags='-O3'

emmake make -j "${RECORDER_BUILD_JOBS:-8}"
emcc -O3 -I. -Ifftools \
    fftools/cmdutils.c fftools/ffmpeg.c fftools/ffmpeg_filter.c \
    fftools/ffmpeg_hw.c fftools/ffmpeg_mux.c fftools/ffmpeg_opt.c \
    fftools/opt_common.c fftools/ffprobe.c \
    -Llibavfilter -Llibavformat -Llibavcodec -Llibswresample -Llibavutil \
    -lavfilter -lavformat -lavcodec -lswresample -lavutil \
    -Wno-deprecated-declarations \
    -sENVIRONMENT=worker -sWASM_BIGINT -sSTACK_SIZE=5MB -sMODULARIZE \
    -sINITIAL_MEMORY=32MB -sALLOW_MEMORY_GROWTH -sEXPORT_NAME=createFFmpegCore \
    "-sEXPORTED_FUNCTIONS=$(node "$source_dir/bind/export.js")" \
    "-sEXPORTED_RUNTIME_METHODS=$(node "$source_dir/bind/export-runtime.js")" \
    -lworkerfs.js --pre-js "$source_dir/bind/bind.js" \
    -o "$output_dir/ffmpeg-core.js"

cp config.h config_components.h ffbuild/config.mak "$output_dir/"
printf '\nOutput: %s\n' "$output_dir"
sha256sum "$output_dir/ffmpeg-core.js" "$output_dir/ffmpeg-core.wasm"
