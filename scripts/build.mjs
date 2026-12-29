import { execFileSync } from 'node:child_process';
import { copyFileSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { build } from 'esbuild';
import project from '../package.json' with { type: 'json' };

const site = 'artifacts/site';
const output = 'artifacts/publish';
// An incremental publish leaves the import map in a changed index.html empty.
for (const stale of [output, 'src/obj/Release', 'src/bin/Release']) rmSync(stale, { recursive: true, force: true });
execFileSync('dotnet', ['publish', 'src', '-c', 'Release', '-o', output, '-v:q'], { stdio: 'inherit' });
rmSync(site, { recursive: true, force: true });
renameSync(`${output}/wwwroot`, site);
await build({ entryPoints: ['web/app.js'], outfile: `${site}/app.js`, bundle: true,
  format: 'esm', platform: 'browser', target: 'es2022', minify: true, legalComments: 'inline' });
copyFileSync(new URL(import.meta.resolve('sculta-3d/sculta.wasm')), `${site}/sculta.wasm`);
const notices = Object.entries(project.dependencies).map(([pkg, version]) =>
  `${pkg} ${version}\n\n${readFileSync(`node_modules/${pkg}/LICENSE`, 'utf8')}`);
writeFileSync(`${site}/licenses.txt`, notices.join('\n\n'));
