# bloodstream

⚠️ Built in pre-alpha Blood. Single-pass, zero-dependency HTML-to-Markdown engine.

```sh
npx bloodstream --minimal < page.html
```

```js
import { htmlToMarkdown, StreamConverter } from 'bloodstream/wasm'

htmlToMarkdown('<h1>Hello</h1>', { minimal: true })
```

The command runs a native binary where a platform package has one, and WASM elsewhere. `--split`,
`--json` and `llms` need the native binary.
