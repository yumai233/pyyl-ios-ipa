/**
 * installReprepare.ts — 市场/草稿安装屏的「缓存失效自动重准备」登记表（2026-12-25）。
 *
 * 架构约束（FX-2323）：InstallScreen 只负责发送已经准备好的安装包，不直接下载/编译。
 * 因此由准备安装包的一方（DetailScreen / DraftsScreen）在跳转安装屏前登记一份准备参数；
 * 如果安装屏发现本机缓存过期、机型不匹配或摘要不一致，凭这份登记自动重新准备一次，
 * 仍失败就停在明确错误，不无限重试。编辑器（Wizard/Extras）每次安装前刚编译并写好新缓存，不登记。
 */
import {ensureInstallPackage, type EnsureInstallPackageInput} from './installPackage';

type ReprepareRecord = Pick<
  EnsureInstallPackageInput,
  'designId' | 'key' | 'name' | 'coverUrl' | 'owner' | 'targetId' | 'packageSha256' | 'archiveSha256' | 'preferSourceScreen'
>;

const registry = new Map<string, ReprepareRecord>();

export function registerInstallReprepare(input: EnsureInstallPackageInput): void {
  const designId = String(input.designId || '').trim();
  if (!designId) return;
  registry.set(designId, {
    designId,
    key: String(input.key || designId),
    name: input.name,
    coverUrl: input.coverUrl,
    owner: input.owner === true,
    targetId: input.targetId,
    packageSha256: input.packageSha256,
    archiveSha256: input.archiveSha256,
    preferSourceScreen: input.preferSourceScreen,
  });
}

export function hasInstallReprepare(designId: string): boolean {
  return registry.has(String(designId || '').trim());
}

export type ReprepareOutcome = {ok: true} | {ok: false; error: unknown};

/** 自动重新准备一次；绝不递归重试。失败时保留真实错误，便于界面区分未上架 / 接口异常 / 网络错误。 */
export async function tryInstallReprepare(designId: string, targetId: string): Promise<ReprepareOutcome> {
  const rec = registry.get(String(designId || '').trim());
  if (!rec) return {ok: false, error: null};
  try {
    await ensureInstallPackage({
      ...rec,
      targetId: String(targetId || '').trim() || rec.targetId || 'pace-4',
    });
    return {ok: true};
  } catch (error) {
    return {ok: false, error};
  }
}

export function clearInstallReprepare(designId: string): void {
  registry.delete(String(designId || '').trim());
}