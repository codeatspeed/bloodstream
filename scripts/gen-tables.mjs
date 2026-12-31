#!/usr/bin/env node
// Generates src/engine/tables.blood: tag ids, a perfect hash over tag names, byte classes and
// the HTML 4 named entities. Run `node scripts/gen-tables.mjs` after editing.
import fs from 'node:fs'

// id name -> HTML tag names. Order defines the numeric id (0 is "unknown inline element").
const groups = {
  H1: ['h1'], H2: ['h2'], H3: ['h3'], H4: ['h4'], H5: ['h5'], H6: ['h6'],
  // Blocks separated by a blank line.
  BLOCK: ['p', 'div', 'section', 'article', 'header', 'figure', 'figcaption', 'address', 'dl', 'dt',
    'hgroup', 'fieldset', 'details', 'summary', 'body', 'html', 'legend', 'center', 'caption', 'optgroup'],
  // Blocks separated by a single newline.
  LINE: ['dd', 'option'],
  MAIN: ['main'], BR: ['br'], HR: ['hr'],
  STRONG: ['strong', 'b'], EM: ['em', 'i'], DEL: ['del', 's', 'strike'],
  CODE: ['code', 'kbd', 'samp', 'tt'],
  SUP: ['sup'], SUB: ['sub'], INS: ['ins', 'u'], MARK: ['mark'], Q: ['q'],
  PRE: ['pre'], UL: ['ul', 'menu', 'dir'], OL: ['ol'], LI: ['li'], INPUT: ['input'],
  A: ['a'], IMG: ['img'],
  TABLE: ['table'], TR: ['tr'], TH: ['th'], TD: ['td'],
  BLOCKQUOTE: ['blockquote'],
  TITLE: ['title'], META: ['meta'], LINK: ['link'],
  RAW: ['script', 'style'], TEXTAREA: ['textarea'],
  // Dropped in every mode.
  DROP: ['noscript', 'template', 'svg'],
  // Dropped by --minimal.
  CHROME: ['nav', 'footer', 'aside', 'form', 'iframe', 'canvas', 'dialog', 'button', 'select', 'object', 'embed'],
  // Interact mode needs these three apart from the rest; the converter treats VOID as nothing.
  VOID: ['area', 'base', 'col', 'param', 'source', 'track', 'wbr'],
}

// Names over eight bytes keep their last eight and set the top bit, so "x-template" never
// collides with "template".
function key(name) {
  let k = 0n
  for (const c of name) k = BigInt.asUintN(64, (k << 8n) | BigInt(c.charCodeAt(0)))
  return name.length > 8 ? k | (1n << 63n) : k
}

const names = []
const ids = Object.keys(groups)
ids.forEach((g, i) => groups[g].forEach(n => names.push([n, key(n), i + 1])))

const BITS = 8n
let mul = 0x9e3779b97f4a7c15n
let table
for (;;) {
  table = new Map()
  const ok = names.every(([, k, id]) => {
    const h = Number(BigInt.asUintN(64, k * mul) >> (64n - BITS))
    if (table.has(h)) return false
    table.set(h, [k, id])
    return true
  })
  if (ok) break
  mul = BigInt.asUintN(64, mul * 6364136223846793005n + 2n) | 1n
}
const size = 1 << Number(BITS)
const rows = (xs, n) => {
  let s = ''
  for (let i = 0; i < xs.length; i += n) s += '    ' + xs.slice(i, i + n).join(', ') + (i + n < xs.length ? ',\n' : '\n')
  return s
}
const keys = Array.from({ length: size }, (_, i) => table.has(i) ? '0x' + table.get(i)[0].toString(16) : '0')
const idv = Array.from({ length: size }, (_, i) => table.has(i) ? table.get(i)[1] : 0)

// Byte classes: 1 ends a plain run in every context, 2 is a space, 4 may need a Markdown escape,
// 8 is a tag-name terminator, 16 is whitespace, 32 ends a tag or starts a quoted value. In a link's
// URL, 64 needs decoding or escaping and 128 may need it.
const cls = Array.from({ length: 256 }, (_, b) => {
  const c = String.fromCharCode(b)
  let v = 0
  if ('<&\n\t\r\f'.includes(c) || b === 0xc2) v |= 1
  if (c === ' ') v |= 2
  if ('*_`[]\\~|'.includes(c)) v |= 4
  if (' \n\t\r\f/>'.includes(c)) v |= 8
  if (' \n\t\r\f'.includes(c)) v |= 16
  if ('>"\''.includes(c)) v |= 32
  if (b <= 32 || '&<>\\|'.includes(c)) v |= 64
  if ('()?'.includes(c)) v |= 128
  return v
})

const ents = `quot 34 amp 38 lt 60 gt 62 apos 39 AMP 38 LT 60 GT 62 QUOT 34 COPY 169 REG 174 nbsp 160 iexcl 161 cent 162 pound 163 curren 164 yen 165 brvbar 166 sect 167
uml 168 copy 169 ordf 170 laquo 171 not 172 shy 173 reg 174 macr 175 deg 176 plusmn 177 sup2 178 sup3 179 acute 180
micro 181 para 182 middot 183 cedil 184 sup1 185 ordm 186 raquo 187 frac14 188 frac12 189 frac34 190 iquest 191
Agrave 192 Aacute 193 Acirc 194 Atilde 195 Auml 196 Aring 197 AElig 198 Ccedil 199 Egrave 200 Eacute 201 Ecirc 202
Euml 203 Igrave 204 Iacute 205 Icirc 206 Iuml 207 ETH 208 Ntilde 209 Ograve 210 Oacute 211 Ocirc 212 Otilde 213
Ouml 214 times 215 Oslash 216 Ugrave 217 Uacute 218 Ucirc 219 Uuml 220 Yacute 221 THORN 222 szlig 223 agrave 224
aacute 225 acirc 226 atilde 227 auml 228 aring 229 aelig 230 ccedil 231 egrave 232 eacute 233 ecirc 234 euml 235
igrave 236 iacute 237 icirc 238 iuml 239 eth 240 ntilde 241 ograve 242 oacute 243 ocirc 244 otilde 245 ouml 246
divide 247 oslash 248 ugrave 249 uacute 250 ucirc 251 uuml 252 yacute 253 thorn 254 yuml 255 OElig 338 oelig 339
Scaron 352 scaron 353 Yuml 376 fnof 402 circ 710 tilde 732 Alpha 913 Beta 914 Gamma 915 Delta 916 Epsilon 917 Zeta 918
Eta 919 Theta 920 Iota 921 Kappa 922 Lambda 923 Mu 924 Nu 925 Xi 926 Omicron 927 Pi 928 Rho 929 Sigma 931 Tau 932
Upsilon 933 Phi 934 Chi 935 Psi 936 Omega 937 alpha 945 beta 946 gamma 947 delta 948 epsilon 949 zeta 950 eta 951
theta 952 iota 953 kappa 954 lambda 955 mu 956 nu 957 xi 958 omicron 959 pi 960 rho 961 sigmaf 962 sigma 963 tau 964
upsilon 965 phi 966 chi 967 psi 968 omega 969 thetasym 977 upsih 978 piv 982 ensp 8194 emsp 8195 thinsp 8201 zwnj 8204
zwj 8205 lrm 8206 rlm 8207 ndash 8211 mdash 8212 lsquo 8216 rsquo 8217 sbquo 8218 ldquo 8220 rdquo 8221 bdquo 8222
dagger 8224 Dagger 8225 bull 8226 hellip 8230 permil 8240 prime 8242 Prime 8243 lsaquo 8249 rsaquo 8250 oline 8254
frasl 8260 euro 8364 image 8465 weierp 8472 real 8476 trade 8482 alefsym 8501 larr 8592 uarr 8593 rarr 8594 darr 8595
harr 8596 crarr 8629 lArr 8656 uArr 8657 rArr 8658 dArr 8659 hArr 8660 forall 8704 part 8706 exist 8707 empty 8709
nabla 8711 isin 8712 notin 8713 ni 8715 prod 8719 sum 8721 minus 8722 lowast 8727 radic 8730 prop 8733 infin 8734
ang 8736 and 8743 or 8744 cap 8745 cup 8746 int 8747 there4 8756 sim 8764 cong 8773 asymp 8776 ne 8800 equiv 8801
le 8804 ge 8805 sub 8834 sup 8835 nsub 8836 sube 8838 supe 8839 oplus 8853 otimes 8855 perp 8869 sdot 8901 lceil 8968
rceil 8969 lfloor 8970 rfloor 8971 lang 9001 rang 9002 loz 9674 spades 9824 clubs 9827 hearts 9829 diams 9830
check 10003 lbrack 91 rbrack 93 lpar 40 rpar 41 num 35 excl 33 comma 44 period 46 colon 58 semi 59 sol 47 bsol 92
lowbar 95 grave 96 ast 42 plus 43 equals 61 quest 63 commat 64 dollar 36 percnt 37 lcub 123 rcub 125 vert 124 Tab 9 NewLine 10
hyphen 8208 dash 8208 horbar 8213 star 9734 starf 9733 phone 9742 cross 10007 rightarrow 8594 leftarrow 8592`.split(/\s+/)
const first = new Map()
for (let i = 0; i < ents.length; i += 2) {
  const c = ents[i][0]
  if (!first.has(c)) first.set(c, [])
  first.get(c).push([ents[i], +ents[i + 1]])
}
// Blob: for each entity `tail_len, name[1..], 2-byte big-endian code point`, grouped by first letter.
const blob = []
const offs = new Array(59).fill(0)
for (let i = 0; i < 58; i++) {
  offs[i] = blob.length
  for (const [n, cp] of first.get(String.fromCharCode(65 + i)) ?? []) {
    if (cp > 0xffff) throw new Error(`entity ${n} code point ${cp} exceeds u16`)
    blob.push(n.length - 1, ...Buffer.from(n.slice(1)), (cp >> 8) & 255, cp & 255)
  }
}
offs[58] = blob.length

let s = '// Generated by scripts/gen-tables.mjs. Do not edit.\nnamespace bloodstream.engine\n\npub const T_OTHER: u8 = 0\n'
ids.forEach((g, i) => { s += `pub const T_${g}: u8 = ${i + 1}\n` })
s += `\npub const TAG_MUL: u64 = 0x${mul.toString(16)}\npub const TAG_KEYS: [u64; ${size}] = [\n${rows(keys, 8)}]\n`
s += `pub const TAG_IDS: [u8; ${size}] = [\n${rows(idv, 32)}]\n`
s += `pub const CLS: [u8; 256] = [\n${rows(cls, 32)}]\n`
s += `pub const ENT_AT: [u16; 59] = [\n${rows(offs, 20)}]\n`
s += `pub const ENT_BLOB: [u8; ${blob.length}] = [\n${rows(blob, 32)}]\n`
fs.writeFileSync(new URL('../src/engine/tables.blood', import.meta.url), s)
console.log(`tags=${names.length} entities=${ents.length / 2} blob=${blob.length}`)
