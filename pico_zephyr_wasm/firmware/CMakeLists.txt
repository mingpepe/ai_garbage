cmake_minimum_required(VERSION 3.20.0)

find_package(Zephyr REQUIRED HINTS $ENV{ZEPHYR_BASE})
project(pico_zephyr_wasm LANGUAGES C)

set(WASM3_DIR ${CMAKE_CURRENT_SOURCE_DIR}/../submodules/wasm3/source)

set(WASM3_SOURCES
    ${WASM3_DIR}/m3_bind.c
    ${WASM3_DIR}/m3_code.c
    ${WASM3_DIR}/m3_compile.c
    ${WASM3_DIR}/m3_core.c
    ${WASM3_DIR}/m3_deterministic.c
    ${WASM3_DIR}/m3_env.c
    ${WASM3_DIR}/m3_exec.c
    ${WASM3_DIR}/m3_function.c
    ${WASM3_DIR}/m3_info.c
    ${WASM3_DIR}/m3_module.c
    ${WASM3_DIR}/m3_parse.c
    ${WASM3_DIR}/m3_validate.c
    ${WASM3_DIR}/m3_xxh64.c
)

target_sources(app PRIVATE
    src/main.c
    src/wasm_engine.c
    ${WASM3_SOURCES}
)

target_include_directories(app PRIVATE
    src
    ${WASM3_DIR}
)

# Tune Wasm3 for Cortex-M0+ (264 KB SRAM, no FPU)
target_compile_definitions(app PRIVATE
    d_m3HasFloat=0
    d_m3NoFloatDynamic=1
    d_m3HasTypedRefs=0
    d_m3HasStackSwitching=0
    d_m3HasSnapshots=0
    d_m3HasExceptionHandling=0
    d_m3HasAtomics=0
    d_m3HasMemory64=0
    d_m3HasWideArithmetic=0
    d_m3CodePageAlignSize=4096
    d_m3MaxFunctionStackHeight=256
    d_m3MaxNativeStack=0
    d_m3VerboseErrorMessages=1
)

# Suppress benign third-party warnings inside wasm3 on 32-bit ARM GCC
set_source_files_properties(${WASM3_SOURCES} PROPERTIES
    COMPILE_OPTIONS "-Wno-unused-function;-Wno-unused-variable;-Wno-unused-parameter;-Wno-sign-compare;-Wno-format"
)
