import { isBuiltin } from 'node:module';
import { relative, sep } from 'node:path';
import ts from 'typescript';
import { expect, test } from 'vitest';

test('browser modules and shared contracts only import from their own application layers', () => {
  const config = ts.readConfigFile('tsconfig.json', ts.sys.readFile);
  const { options, fileNames } = ts.parseJsonConfigFileContent(config.config, ts.sys, process.cwd());
  const errors: string[] = [];
  for (const file of fileNames) {
    const layer = relative(process.cwd(), file).split(sep)[0];
    if (layer !== 'shared' && layer !== 'src') continue;
    const source = ts.sys.readFile(file)!;
    for (const { fileName: specifier } of ts.preProcessFile(source, true, true).importedFiles) {
      const target = ts.resolveModuleName(specifier, file, options, ts.sys).resolvedModule;
      const targetLayer = target && relative(process.cwd(), target.resolvedFileName).split(sep)[0];
      const serverLibrary = isBuiltin(specifier) || /^(?:pg|drizzle-orm|fastify|@fastify\/[^/]+)(?:\/|$)/.test(specifier);
      if (serverLibrary || (targetLayer && targetLayer !== 'node_modules' && targetLayer !== 'shared' && targetLayer !== layer)) {
        errors.push(relative(process.cwd(), file) + ' → ' + specifier);
      }
    }
  }
  expect(errors).toEqual([]);
});
