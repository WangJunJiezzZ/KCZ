import { copyFile, cp, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('.', import.meta.url));
const output = join(root, 'dist');
await mkdir(output, { recursive: true });
await cp(join(root, 'public'), output, { recursive: true });
await Promise.all([
  copyFile(join(root, '../app/src/main/res/mipmap-xxxhdpi/ic_launcher.png'), join(output, 'logo.png')),
  copyFile(join(root, 'node_modules/hls.js/dist/hls.light.mjs'), join(output, 'hls.js')),
  copyFile(join(root, 'node_modules/hls.js/LICENSE'), join(output, 'hls-LICENSE.txt'))
]);
