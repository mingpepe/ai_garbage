(module
  (import "env" "i2c_write_reg" (func $i2c_write_reg (param i32 i32 i32) (result i32)))
  (import "env" "i2c_read_reg"  (func $i2c_read_reg  (param i32 i32) (result i32)))
  (import "env" "delay_ms"      (func $delay_ms      (param i32)))
  (import "env" "emit_trace"    (func $emit_trace    (param i32 i32 i32)))

  ;; 1 page = 64 KiB
  ;; 0x0000..0x00FF : 64 x i32 virtual registers (R0..R63)
  ;; 0x0100..0x20FF : Program bytecode buffer (8 bytes per instruction)
  (memory (export "memory") 1)

  (func $clear_regs (export "clear_regs")
    (local $i i32)
    (local.set $i (i32.const 0))
    (block $done
      (loop $loop
        (br_if $done (i32.ge_u (local.get $i) (i32.const 256)))
        (i32.store (local.get $i) (i32.const 0))
        (local.set $i (i32.add (local.get $i) (i32.const 4)))
        (br $loop)
      )
    )
  )

  (func $get_reg (param $idx i32) (result i32)
    (i32.load (i32.shl (i32.and (local.get $idx) (i32.const 63)) (i32.const 2)))
  )

  (func $set_reg (param $idx i32) (param $val i32)
    (i32.store
      (i32.shl (i32.and (local.get $idx) (i32.const 63)) (i32.const 2))
      (local.get $val)
    )
  )

  (func (export "run_program") (param $prog_offset i32) (param $instr_count i32) (result i32)
    (local $pc i32)
    (local $steps i32)
    (local $addr i32)
    (local $op i32)
    (local $a i32)
    (local $b i32)
    (local $c i32)
    (local $imm i32)
    (local $lhs i32)
    (local $rhs i32)
    (local $res i32)
    (local $alu_op i32)

    ;; Validate buffer bounds inside 64 KiB linear memory
    (if (i32.or
          (i32.lt_s (local.get $prog_offset) (i32.const 256))
          (i32.or
            (i32.le_s (local.get $instr_count) (i32.const 0))
            (i32.gt_s
              (i32.add (local.get $prog_offset) (i32.shl (local.get $instr_count) (i32.const 3)))
              (i32.const 65536)
            )
          )
        )
      (then (return (i32.const -14))) ;; -EFAULT
    )

    (call $clear_regs)
    (local.set $pc (i32.const 0))
    (local.set $steps (i32.const 0))

    (block $exit
      (loop $dispatch
        ;; Step budget guard (MAX_STEPS = 4096)
        (if (i32.ge_u (local.get $steps) (i32.const 4096))
          (then (return (i32.const -110))) ;; -ETIMEDOUT
        )
        (local.set $steps (i32.add (local.get $steps) (i32.const 1)))

        ;; PC bounds guard
        (if (i32.or
              (i32.lt_s (local.get $pc) (i32.const 0))
              (i32.ge_s (local.get $pc) (local.get $instr_count))
            )
          (then (return (i32.const -22))) ;; -EINVAL
        )

        ;; Decode 8-byte instruction at prog_offset + pc * 8
        (local.set $addr
          (i32.add (local.get $prog_offset) (i32.shl (local.get $pc) (i32.const 3)))
        )
        (local.set $op  (i32.load8_u (local.get $addr)))
        (local.set $a   (i32.load8_u (i32.add (local.get $addr) (i32.const 1))))
        (local.set $b   (i32.load8_u (i32.add (local.get $addr) (i32.const 2))))
        (local.set $c   (i32.load8_u (i32.add (local.get $addr) (i32.const 3))))
        (local.set $imm (i32.load    (i32.add (local.get $addr) (i32.const 4))))

        ;; 0x00: NOP
        (if (i32.eq (local.get $op) (i32.const 0x00))
          (then
            (local.set $pc (i32.add (local.get $pc) (i32.const 1)))
            (br $dispatch)
          )
        )

        ;; 0x01: WRITE_REG (a=i2c_addr, b=reg_addr, c=mode[0:imm, 1:reg[imm]])
        (if (i32.eq (local.get $op) (i32.const 0x01))
          (then
            (if (i32.eq (local.get $c) (i32.const 1))
              (then (local.set $rhs (i32.and (call $get_reg (local.get $imm)) (i32.const 0xff))))
              (else (local.set $rhs (i32.and (local.get $imm) (i32.const 0xff))))
            )
            (local.set $res (call $i2c_write_reg (local.get $a) (local.get $b) (local.get $rhs)))
            (if (i32.lt_s (local.get $res) (i32.const 0))
              (then (return (local.get $res)))
            )
            (local.set $pc (i32.add (local.get $pc) (i32.const 1)))
            (br $dispatch)
          )
        )

        ;; 0x02: READ_REG (a=dst_reg, b=i2c_addr, c=reg_addr)
        (if (i32.eq (local.get $op) (i32.const 0x02))
          (then
            (local.set $res (call $i2c_read_reg (local.get $b) (local.get $c)))
            (if (i32.lt_s (local.get $res) (i32.const 0))
              (then (return (local.get $res)))
            )
            (call $set_reg (local.get $a) (local.get $res))
            (local.set $pc (i32.add (local.get $pc) (i32.const 1)))
            (br $dispatch)
          )
        )

        ;; 0x03: DELAY_MS (c=1 ? R[a] : imm)
        (if (i32.eq (local.get $op) (i32.const 0x03))
          (then
            (if (i32.eq (local.get $c) (i32.const 1))
              (then (call $delay_ms (call $get_reg (local.get $a))))
              (else (call $delay_ms (local.get $imm)))
            )
            (local.set $pc (i32.add (local.get $pc) (i32.const 1)))
            (br $dispatch)
          )
        )

        ;; 0x04: SET_IMM (R[a] = imm)
        (if (i32.eq (local.get $op) (i32.const 0x04))
          (then
            (call $set_reg (local.get $a) (local.get $imm))
            (local.set $pc (i32.add (local.get $pc) (i32.const 1)))
            (br $dispatch)
          )
        )

        ;; 0x05: ALU (a=dst, b=lhs_reg, c=op | (rhs_is_reg ? 0x80 : 0), imm=rhs)
        (if (i32.eq (local.get $op) (i32.const 0x05))
          (then
            (local.set $lhs (call $get_reg (local.get $b)))
            (if (i32.ne (i32.and (local.get $c) (i32.const 0x80)) (i32.const 0))
              (then (local.set $rhs (call $get_reg (local.get $imm))))
              (else (local.set $rhs (local.get $imm)))
            )
            (local.set $alu_op (i32.and (local.get $c) (i32.const 0x7f)))
            (local.set $res (i32.const 0))

            (if (i32.eq (local.get $alu_op) (i32.const 0x01))
              (then (local.set $res (i32.add (local.get $lhs) (local.get $rhs)))))
            (if (i32.eq (local.get $alu_op) (i32.const 0x02))
              (then (local.set $res (i32.sub (local.get $lhs) (local.get $rhs)))))
            (if (i32.eq (local.get $alu_op) (i32.const 0x03))
              (then (local.set $res (i32.and (local.get $lhs) (local.get $rhs)))))
            (if (i32.eq (local.get $alu_op) (i32.const 0x04))
              (then (local.set $res (i32.or  (local.get $lhs) (local.get $rhs)))))
            (if (i32.eq (local.get $alu_op) (i32.const 0x05))
              (then (local.set $res (i32.xor (local.get $lhs) (local.get $rhs)))))
            (if (i32.eq (local.get $alu_op) (i32.const 0x06))
              (then (local.set $res (i32.eq  (local.get $lhs) (local.get $rhs)))))
            (if (i32.eq (local.get $alu_op) (i32.const 0x07))
              (then (local.set $res (i32.ne  (local.get $lhs) (local.get $rhs)))))
            (if (i32.eq (local.get $alu_op) (i32.const 0x08))
              (then (local.set $res (i32.lt_s (local.get $lhs) (local.get $rhs)))))
            (if (i32.eq (local.get $alu_op) (i32.const 0x09))
              (then (local.set $res (i32.gt_s (local.get $lhs) (local.get $rhs)))))
            (if (i32.eq (local.get $alu_op) (i32.const 0x0a))
              (then (local.set $res (i32.le_s (local.get $lhs) (local.get $rhs)))))
            (if (i32.eq (local.get $alu_op) (i32.const 0x0b))
              (then (local.set $res (i32.ge_s (local.get $lhs) (local.get $rhs)))))

            (call $set_reg (local.get $a) (local.get $res))
            (local.set $pc (i32.add (local.get $pc) (i32.const 1)))
            (br $dispatch)
          )
        )

        ;; 0x06: JZ (if R[a] == 0 then pc = imm else pc = pc + 1)
        (if (i32.eq (local.get $op) (i32.const 0x06))
          (then
            (if (i32.eqz (call $get_reg (local.get $a)))
              (then (local.set $pc (local.get $imm)))
              (else (local.set $pc (i32.add (local.get $pc) (i32.const 1))))
            )
            (br $dispatch)
          )
        )

        ;; 0x07: JMP (pc = imm)
        (if (i32.eq (local.get $op) (i32.const 0x07))
          (then
            (local.set $pc (local.get $imm))
            (br $dispatch)
          )
        )

        ;; 0x08: EMIT (a=tag, c=1 ? imm : R[b])
        (if (i32.eq (local.get $op) (i32.const 0x08))
          (then
            (if (i32.eq (local.get $c) (i32.const 1))
              (then (call $emit_trace (local.get $pc) (local.get $a) (local.get $imm)))
              (else (call $emit_trace (local.get $pc) (local.get $a) (call $get_reg (local.get $b))))
            )
            (local.set $pc (i32.add (local.get $pc) (i32.const 1)))
            (br $dispatch)
          )
        )

        ;; 0xFF: HALT (a == 1 ? return R[b] : return imm)
        (if (i32.eq (local.get $op) (i32.const 0xff))
          (then
            (if (i32.eq (local.get $a) (i32.const 1))
              (then (return (call $get_reg (local.get $b))))
              (else (return (local.get $imm)))
            )
          )
        )

        ;; Invalid opcode
        (return (i32.const -95)) ;; -ENOTSUP
      )
    )
    (i32.const 0)
  )
)
