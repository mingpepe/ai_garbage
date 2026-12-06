cmake_minimum_required(VERSION 3.20)

set(CMAKE_SYSTEM_NAME Generic)
set(CMAKE_SYSTEM_PROCESSOR arm)

set(SDK_BIN "${CMAKE_CURRENT_SOURCE_DIR}/../.tools/zephyr-sdk-0.16.8/arm-zephyr-eabi/bin")
set(CMAKE_C_COMPILER "${SDK_BIN}/arm-zephyr-eabi-gcc")
set(CMAKE_ASM_COMPILER "${SDK_BIN}/arm-zephyr-eabi-gcc")
set(CMAKE_OBJCOPY "${SDK_BIN}/arm-zephyr-eabi-objcopy")
set(CMAKE_SIZE "${SDK_BIN}/arm-zephyr-eabi-size")
set(CMAKE_TRY_COMPILE_TARGET_TYPE STATIC_LIBRARY)

project(baremetal_wasm3 LANGUAGES C ASM)

set(WASM3_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../submodules/wasm3/source")
set(SHARED_FW_SRC "${CMAKE_CURRENT_SOURCE_DIR}/../firmware/src")
set(UF2CONV_PY "${CMAKE_CURRENT_SOURCE_DIR}/../submodules/zephyr/scripts/build/uf2conv.py")
set(PYTHON_BIN "${CMAKE_CURRENT_SOURCE_DIR}/../.venv/bin/python")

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

add_executable(baremetal_wasm3.elf
    src/boot2_padded.S
    src/startup_rp2040.c
    src/rp2040_hw.c
    src/main.c
    ${WASM3_SOURCES}
)

target_include_directories(baremetal_wasm3.elf PRIVATE
    src
    ${SHARED_FW_SRC}
    ${WASM3_DIR}
)

target_compile_options(baremetal_wasm3.elf PRIVATE
    -mcpu=cortex-m0plus
    -mthumb
    -Og
    -g3
    -ffunction-sections
    -fdata-sections
    -fno-common
    -Wall
    -Wno-unused-function
    -Wno-unused-variable
    -Wno-unused-parameter
    -Wno-sign-compare
)

target_compile_definitions(baremetal_wasm3.elf PRIVATE
    __arm__=1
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

target_link_options(baremetal_wasm3.elf PRIVATE
    -mcpu=cortex-m0plus
    -mthumb
    -T${CMAKE_CURRENT_SOURCE_DIR}/rp2040_baremetal.ld
    --specs=nano.specs
    -Wl,--gc-sections
    -Wl,-Map=${CMAKE_CURRENT_BINARY_DIR}/baremetal_wasm3.map
    -nostartfiles
)

add_custom_command(TARGET baremetal_wasm3.elf POST_BUILD
    COMMAND ${CMAKE_SIZE} $<TARGET_FILE:baremetal_wasm3.elf>
    COMMAND ${CMAKE_OBJCOPY} -O binary $<TARGET_FILE:baremetal_wasm3.elf> ${CMAKE_CURRENT_BINARY_DIR}/baremetal_wasm3.bin
    COMMAND ${CMAKE_OBJCOPY} -O ihex $<TARGET_FILE:baremetal_wasm3.elf> ${CMAKE_CURRENT_BINARY_DIR}/baremetal_wasm3.hex
    COMMAND ${PYTHON_BIN} ${UF2CONV_PY} -c -f 0xe48bff56 -b 0x10000000 -o ${CMAKE_CURRENT_BINARY_DIR}/baremetal_wasm3.uf2 ${CMAKE_CURRENT_BINARY_DIR}/baremetal_wasm3.bin
    COMMENT "Generating baremetal_wasm3.bin, baremetal_wasm3.hex, and baremetal_wasm3.uf2"
)
