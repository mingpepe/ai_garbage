#ifndef PICO_BAREMETAL_RP2040_HW_H_
#define PICO_BAREMETAL_RP2040_HW_H_

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

void bm_platform_init(void);

void bm_uart_putc(char c);
void bm_uart_puts(const char *s);
void bm_printf(const char *fmt, ...);

void bm_delay_ms(uint32_t ms);

int bm_i2c0_write_reg(uint8_t addr7, uint8_t reg, uint8_t val);
int bm_i2c0_read_reg(uint8_t addr7, uint8_t reg, uint8_t *out_val);

void bm_usb_cdc_init(void);
bool bm_usb_cdc_is_configured(void);
bool bm_usb_cdc_read_byte(uint8_t *out_byte);
void bm_usb_cdc_write(const uint8_t *data, size_t len);

#endif /* PICO_BAREMETAL_RP2040_HW_H_ */
