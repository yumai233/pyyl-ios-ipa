const path = require('path');
const {getDefaultConfig, mergeConfig} = require('@react-native/metro-config');

const projectRoot = __dirname;
const repoRoot = path.resolve(projectRoot, '..');

/**
 * Metro 配置（W01：完整模式复用仓库根的无头内核）
 * - watchFolders 把仓库根加进来：`src/watchfaces/editor/*.mjs` 是唯一模型真源，不在 App 里复制一份；
 * - sourceExts 加 `mjs`：内核全部是 .mjs；
 * - nodeModulesPaths 同时看 app-rn 与仓库根的 node_modules（内核只 import 相对路径，但避免漏解）。
 *
 * 机器判据：`test/fx2310-app-editor-core.test.mjs` 核「内核依赖链不含 node: 内置模块」，
 * `__tests__/editor.pro.core.test.ts` 核「RN 侧能 import 到同一份内核」。
 */
const config = {
  watchFolders: [repoRoot],
  resolver: {
    sourceExts: ['js', 'jsx', 'json', 'ts', 'tsx', 'mjs', 'cjs'],
    nodeModulesPaths: [path.join(projectRoot, 'node_modules'), path.join(repoRoot, 'node_modules')],
    extraNodeModules: {
      '@babel/runtime': path.join(projectRoot, 'node_modules/@babel/runtime'),
    },
    disableHierarchicalLookup: false,
  },
};

module.exports = mergeConfig(getDefaultConfig(projectRoot), config);
