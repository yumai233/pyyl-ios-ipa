#import "PyylSecureStore.h"
#import <Security/Security.h>

@implementation PyylSecureStore

RCT_EXPORT_MODULE(PyylSecureStore);

+ (BOOL)requiresMainQueueSetup { return NO; }

+ (NSString *)service { return @"club.pyyl.watchface.session"; }

+ (NSMutableDictionary *)baseQuery:(NSString *)key {
  return [@{
    (__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword,
    (__bridge id)kSecAttrService: [self service],
    (__bridge id)kSecAttrAccount: key
  } mutableCopy];
}

RCT_EXPORT_METHOD(setItem:(NSString *)key value:(NSString *)value resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
{
  if (key.length == 0) { reject(@"SECURE_STORE_BAD_KEY", @"empty key", nil); return; }
  NSData *data = [value dataUsingEncoding:NSUTF8StringEncoding];
  NSMutableDictionary *q = [PyylSecureStore baseQuery:key];
  NSMutableDictionary *add = [q mutableCopy];
  [add setObject:data forKey:(__bridge id)kSecValueData];
  [add setObject:(__bridge id)kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly forKey:(__bridge id)kSecAttrAccessible];
  /* FX-2791：先新增；已存在就原地更新，不再「先删旧值再写新值」（写失败会直接丢登录）。 */
  OSStatus st = SecItemAdd((__bridge CFDictionaryRef)add, NULL);
  if (st == errSecDuplicateItem) {
    NSDictionary *changes = @{(__bridge id)kSecValueData: data};
    st = SecItemUpdate((__bridge CFDictionaryRef)q, (__bridge CFDictionaryRef)changes);
  }
  if (st != errSecSuccess) { reject(@"SECURE_STORE_WRITE_FAILED", [NSString stringWithFormat:@"keychain %d", (int)st], nil); return; }
  resolve(@YES);
}

RCT_EXPORT_METHOD(getItem:(NSString *)key resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
{
  NSMutableDictionary *q = [PyylSecureStore baseQuery:key];
  /* FX-2792：值的类型必须分别是 CFBoolean 和匹配枚举；此前把 key 常量本身当成 value，
     SecItemCopyMatching 每次都返回 errSecParam（-50），secureSet 写后读回永远失败，登录直接报 keychain -50。 */
  [q setObject:(__bridge id)kCFBooleanTrue forKey:(__bridge id)kSecReturnData];
  [q setObject:(__bridge id)kSecMatchLimitOne forKey:(__bridge id)kSecMatchLimit];
  CFTypeRef out = NULL;
  OSStatus st = SecItemCopyMatching((__bridge CFDictionaryRef)q, &out);
  if (st == errSecItemNotFound) { resolve([NSNull null]); return; }
  if (st != errSecSuccess || out == NULL) {
    /* FX-2791：Keychain 偶发不可用交给 JS 重试，不能一次失败就当成未登录。 */
    reject(@"SECURE_STORE_READ_FAILED", [NSString stringWithFormat:@"keychain %d", (int)st], nil);
    return;
  }
  NSData *data = (__bridge_transfer NSData *)out;
  NSString *value = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
  resolve(value ?: [NSNull null]);
}

RCT_EXPORT_METHOD(removeItem:(NSString *)key resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
{
  NSMutableDictionary *q = [PyylSecureStore baseQuery:key];
  OSStatus st = SecItemDelete((__bridge CFDictionaryRef)q);
  if (st != errSecSuccess && st != errSecItemNotFound) { reject(@"SECURE_STORE_REMOVE_FAILED", [NSString stringWithFormat:@"keychain %d", (int)st], nil); return; }
  resolve(@YES);
}

@end

/* FX-SECURITY-P1：只读返回本机 App 身份（Bundle ID / 版本 / 构建号 / Team ID / 是否 Debug 构建）。
   用于官方发行信息核对与安全更新校验；不用于向服务端授予权限。 */
@interface PyylAppIntegrity : NSObject <RCTBridgeModule>
@end

@implementation PyylAppIntegrity

RCT_EXPORT_MODULE(PyylAppIntegrity);

+ (BOOL)requiresMainQueueSetup { return NO; }

static NSString *PyylTeamIdFromEmbeddedProfile(void)
{
  NSString *path = [[NSBundle mainBundle] pathForResource:@"embedded" ofType:@"mobileprovision"];
  if (!path) return @"";
  NSData *data = [NSData dataWithContentsOfFile:path];
  if (!data) return @"";
  NSString *raw = [[NSString alloc] initWithData:data encoding:NSISOLatin1StringEncoding];
  if (!raw) return @"";
  NSRange key = [raw rangeOfString:@"<key>TeamIdentifier</key>"];
  if (key.location == NSNotFound) return @"";
  NSRange tail = NSMakeRange(key.location + key.length, raw.length - (key.location + key.length));
  NSRange start = [raw rangeOfString:@"<string>" options:0 range:tail];
  if (start.location == NSNotFound) return @"";
  NSRange rest = NSMakeRange(start.location + start.length, raw.length - (start.location + start.length));
  NSRange end = [raw rangeOfString:@"</string>" options:0 range:rest];
  if (end.location == NSNotFound) return @"";
  return [raw substringWithRange:NSMakeRange(start.location + start.length, end.location - start.location - start.length)];
}

RCT_EXPORT_METHOD(getAppInfo:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
{
  NSBundle *bundle = [NSBundle mainBundle];
  NSString *teamId = PyylTeamIdFromEmbeddedProfile();
#if DEBUG
  BOOL isDebug = YES;
#else
  BOOL isDebug = NO;
#endif
  resolve(@{
    @"platform": @"ios",
    @"bundleId": bundle.bundleIdentifier ?: @"",
    @"versionName": [bundle objectForInfoDictionaryKey:@"CFBundleShortVersionString"] ?: @"",
    @"buildNumber": [bundle objectForInfoDictionaryKey:@"CFBundleVersion"] ?: @"",
    @"teamId": teamId,
    @"isDebug": @(isDebug),
  });
}

@end
