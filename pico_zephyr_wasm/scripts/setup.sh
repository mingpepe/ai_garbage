#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "==> [1/6] Initializing Git submodules..."
git submodule update --init

echo "==> [2/6] Applying rp2040js hardware & GDB patches..."
if git -C submodules/rp2040js apply --reverse --check "$ROOT_DIR/patches/rp2040js.patch" >/dev/null 2>&1; then
  echo "    rp2040js.patch already applied."
else
  git -C submodules/rp2040js apply "$ROOT_DIR/patches/rp2040js.patch"
  echo "    rp2040js.patch applied."
fi

echo "==> [3/6] Installing Emulator npm dependencies..."
npm --prefix emulator ci

echo "==> [4/6] Setting up Python (.venv) & West modules (cmsis, hal_rpi_pico, picolibc)..."
if [ ! -x "$ROOT_DIR/.venv/bin/west" ]; then
  if command -v uv >/dev/null 2>&1; then
    UV_BIN="$(command -v uv)"
  elif [ -x "$ROOT_DIR/.tools/bin/uv" ]; then
    UV_BIN="$ROOT_DIR/.tools/bin/uv"
  else
    mkdir -p "$ROOT_DIR/.tools/bin"
    curl -LsSf https://astral.sh/uv/install.sh | env UV_INSTALL_DIR="$ROOT_DIR/.tools/bin" sh
    UV_BIN="$ROOT_DIR/.tools/bin/uv"
  fi
  "$UV_BIN" venv --python 3.12 "$ROOT_DIR/.venv"
  "$UV_BIN" pip install --python "$ROOT_DIR/.venv/bin/python" west pyelftools packaging pyyaml pykwalify jsonschema
fi

if [ ! -d "$ROOT_DIR/.west" ]; then
  "$ROOT_DIR/.venv/bin/west" init -l "$ROOT_DIR/submodules/zephyr"
fi
if [ ! -d "$ROOT_DIR/modules/hal/rpi_pico" ]; then
  "$ROOT_DIR/.venv/bin/west" update cmsis hal_rpi_pico picolibc
fi

echo "==> [5/6] Checking Zephyr SDK 0.16.8..."
SDK_DIR="$ROOT_DIR/.tools/zephyr-sdk-0.16.8"
if [ ! -x "$SDK_DIR/arm-zephyr-eabi/bin/arm-zephyr-eabi-gcc" ]; then
  mkdir -p "$ROOT_DIR/.tools"
  SDK_TAR="zephyr-sdk-0.16.8_linux-x86_64_minimal.tar.xz"
  curl -L -o "/tmp/$SDK_TAR" "https://github.com/zephyrproject-rtos/sdk-ng/releases/download/v0.16.8/$SDK_TAR"
  tar -xf "/tmp/$SDK_TAR" -C "$ROOT_DIR/.tools"
  rm -f "/tmp/$SDK_TAR"
  "$SDK_DIR/setup.sh" -t arm-zephyr-eabi -h -c
fi

echo "==> [6/6] Building Wasm VM, Zephyr FW, Bare-metal FW, Emulator, and .NET Host..."
node firmware/wasm/build_wasm.mjs

PATH="$ROOT_DIR/.venv/bin:$PATH" \
ZEPHYR_TOOLCHAIN_VARIANT=zephyr \
ZEPHYR_SDK_INSTALL_DIR="$SDK_DIR" \
  "$ROOT_DIR/.venv/bin/west" build -b rpi_pico firmware -d build

cmake -B build_baremetal -S firmware_baremetal -G Ninja
cmake --build build_baremetal

npm --prefix emulator run build
dotnet build host/PicoWasmHost/PicoWasmHost.csproj

echo ""
echo "Setup & build complete! Next steps:"
echo "  1. Terminal 1: node --enable-source-maps emulator/dist/emulator/src/index.js --fw zephyr"
echo "  2. Terminal 2: node visualizer/server.mjs --port 8090"
echo "  3. Terminal 3: dotnet run --project host/PicoWasmHost/PicoWasmHost.csproj -- --transport socket"
