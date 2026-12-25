# Toolchain bugs

Genuine Blood compiler or package bugs hit while building Bloodstream, each with a small repro and
the workaround in use. Seen with `blood 0.0.22 (#609f4152)` on macOS 27 (Apple M2).

## Cross-compiling to `x86_64-apple-darwin` fails for any program

```blood
namespace rep1

pub fn main() needs { std.sys.Stdio } { std.sys.Stdio.eprintln("hi") }
```

`blood build --release` works. Adding `--target x86_64-apple-darwin` fails in LLVM, with `--dev` too:

```
error: unsupported relocation with subtraction expression, symbol '_.fn_1a0c...' can not be
undefined in a subtraction expression
error: cannot compile inline asm
```

With `--lto thin`, Apple's linker crashes on the same objects.

**Workaround:** there is no `darwin-x64` binary. The npm launcher runs the WASM build there.
