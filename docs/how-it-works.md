# How it works

Most converters parse HTML into a tree, then walk the tree and write Markdown. bloodstream builds
no tree. It reads the bytes from first to last and writes as it goes. It is about 4,600 lines of
[Blood](https://github.com/anomalyco/blood).

## One pass

The scanner jumps from one `<` to the next. The search in between compares many bytes at once, so
plain text costs very little.

Finding the end of a tag is harder, because a `>` inside quotes does not count. It checks 32 bytes at
a time and works out for all of them at once which are inside quotes. The places of the quotes are
kept, so a link finds its `href` without reading its attributes again.

At a tag it reads the name into one 64-bit number and finds it in a table built so that no two
tags share a slot. A script, a style sheet or a drawing is skipped without looking inside: the
scanner only searches for its end.

All it remembers about the page is a stack with the elements that are open right now, up to 512 of
them.

## Nothing is written early

Markdown breaks easily when structure is written too soon. An empty `<b></b>` becomes `****`, and
three nested `<div>`s become six line breaks.

So a tag only asks for something: a line break, a space, a `**`. The request is carried out when
the next piece of text arrives. An empty element gets no text, so it leaves nothing behind, and ten
requests for a line break give one.

## What it holds back

Because of that, nearly everything already written is final and can leave at once. Four things wait:

- a **code span**, since its backticks depend on its content,
- a **code block**, for the same reason,
- a **table row**, which is dropped when it turns out empty,
- the **last eight bytes**, because `<b>a</b><b>b</b>` has to become `**ab**`.

This is why memory stays flat. The 1.8 MB Wikipedia page takes 2.6 MiB, and most of that is the
program itself. The numbers are on the [benchmarks page](../BENCHMARKS.md#memory).

A chunk may end anywhere, even in the middle of a tag or a character. The output is the same as for
the whole page at once. The [random tests](../bench/README.md) check exactly that.

## Escaping

Text that looks like Markdown gets a backslash, but only where it would really be read as Markdown.
`5 * 3` and `snake_case` stay as they are. A `#` is escaped only at the start of a line.

## Checking that nothing is lost

Speed is easy to get by dropping text. So every test page is converted, rendered back to HTML by an
independent Markdown parser, and compared word by word with what an independent HTML parser sees in
the original. On the [seven mdream pages](../BENCHMARKS.md#is-any-text-lost) no word is lost.

## Native and WASM

The same source builds the command line program and the WASM module. The module has no imports. It
is 78 KB, or 37 KB compressed, because everything that writes output goes through a few small
shared functions. Interact mode is a second module that loads when it is first used.
