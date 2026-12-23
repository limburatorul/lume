// Packs release/win-unpacked into release/Lume-<version>.msix for the Microsoft Store (npm run msix).
// The Store signs the package itself. MSIX_IDENTITY / MSIX_PUBLISHER come from Partner Center's
// Product identity page for "Protagonist Lume" (9PGS2BDZ1T8L); the publisher is the studio's account.
import { execFileSync } from 'child_process'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'fs'
import { join, relative } from 'path'

const root = join(import.meta.dirname, '..')
const unpacked = join(root, 'release', 'win-unpacked')
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
const fill = {
  IDENTITY: process.env.MSIX_IDENTITY ?? 'ProtagonistLabs.ProtagonistLume',
  PUBLISHER: process.env.MSIX_PUBLISHER ?? 'CN=C4032B21-C98C-427C-8800-A733AAC42CA2',
  PUBLISHER_DISPLAY: 'Protagonist Labs',
  DISPLAY_NAME: process.env.MSIX_NAME ?? 'Protagonist Lume',
  VERSION: `${version}.0` // the Store wants the fourth part 0
}
const esc = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
const manifest = readFileSync(join(root, 'build', 'appx', 'AppxManifest.xml'), 'utf8').replace(/\$\{(\w+)\}/g, (_, k) => esc(fill[k]))
const stage = join(root, 'release', 'msix')
const manifestPath = join(stage, 'AppxManifest.xml')
mkdirSync(stage, { recursive: true })
writeFileSync(manifestPath, manifest)

const lines = ['[Files]', `"${manifestPath}" "AppxManifest.xml"`]
const walk = (dir) => {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) walk(p)
    else lines.push(`"${p}" "${relative(unpacked, p)}"`)
  }
}
walk(unpacked)
// breakaway.exe starts what Lume launches outside the package's container (build/appx/breakaway.cs, executor.ts).
const csc = join(process.env.WINDIR, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
execFileSync(csc, ['-nologo', '-optimize', '-target:winexe', '-out:' + join(stage, 'breakaway.exe'), join(root, 'build', 'appx', 'breakaway.cs')], { stdio: 'inherit' })
lines.push(`"${join(stage, 'breakaway.exe')}" "breakaway.exe"`)
for (const f of readdirSync(join(root, 'build', 'appx'))) if (f.endsWith('.png')) lines.push(`"${join(root, 'build', 'appx', f)}" "assets\\${f}"`)
writeFileSync(join(stage, 'mapping.txt'), lines.join('\r\n'))

const sdk = 'C:\\Program Files (x86)\\Windows Kits\\10\\bin'
const kit = readdirSync(sdk).filter((d) => /^10\./.test(d)).sort().pop()
const out = join(root, 'release', `Lume-${version}.msix`)
execFileSync(join(sdk, kit, 'x64', 'makeappx.exe'), ['pack', '/o', '/f', join(stage, 'mapping.txt'), '/p', out], { stdio: 'inherit' })
console.log(`${out}\n${fill.IDENTITY} ${fill.VERSION} ${fill.PUBLISHER}`)
