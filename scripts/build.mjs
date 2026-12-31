import { execFileSync } from 'node:child_process';
import { copyFileSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { build } from 'esbuild';
import project from '../package.json' with { type: 'json' };

const site = 'artifacts/site';
const output = 'artifacts/publish', silk = 'artifacts/publish-silk';
// An incremental publish leaves the import map in a changed index.html empty.
for (const stale of ['src/obj/Release', 'src/bin/Release']) rmSync(stale, { recursive: true, force: true });
for (const [source, target] of [['src', output], ['silk', silk]]) {
  rmSync(target, { recursive: true, force: true });
  execFileSync('dotnet', ['publish', source, '-c', 'Release', '-o', target, '-v:q'], { stdio: 'inherit' });
}
rmSync(site, { recursive: true, force: true });
renameSync(`${output}/wwwroot`, site);
// Silk.NET 렌더러는 별도 .NET 런타임이라 선택할 때만 내려받는다.
renameSync(`${silk}/wwwroot`, `${site}/silk`);
await build({ entryPoints: ['web/app.js'], outfile: `${site}/app.js`, bundle: true,
  format: 'esm', platform: 'browser', target: 'es2022', minify: true, legalComments: 'inline' });
copyFileSync(new URL(import.meta.resolve('sculta-3d/sculta.wasm')), `${site}/sculta.wasm`);
const notices = Object.entries(project.dependencies).map(([pkg, version]) =>
  `${pkg} ${version}\n\n${readFileSync(`node_modules/${pkg}/LICENSE`, 'utf8')}`);
notices.push(`Silk.NET\n\n${readFileSync('silk/LICENSE.Silk.NET.txt', 'utf8')}`);
writeFileSync(`${site}/licenses.txt`, notices.join('\n\n'));
