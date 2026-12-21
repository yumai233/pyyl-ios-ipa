//
//  PyylFontLoader.m — 引力表盘 iOS 上传字体（TTF/OTF）加载 / 持久化模块
//
//  与 Android FontLoaderModule 同名同参：loadFont(family, filePath) → Promise。
//  · 校验文件存在且 CoreText 能解析（CTFontManagerCreateFontDescriptorsFromURL）；
//  · 复制到 Application Support/PyylFonts（选择器给的临时 URI 关闭 App 后也能重开）；
//  · CTFontManagerRegisterFontsForURL(kCTFontManagerScopePersistent) 注册到系统字体表；
//    AlreadyRegistered(105) 视为成功（幂等，重复导入同一字体不报错）；
//  · 把 family → 实际 PostScript/family 名写入 NSUserDefaults 索引，重开 / 重复注册 / 诊断可查。
//  · 任何失败都 reject 明确错误码，由 JS 回退并如实提示；不静默吞掉。
//
#import "PyylFontLoader.h"
#import <UIKit/UIKit.h>
#import <CoreText/CoreText.h>
#import <Foundation/Foundation.h>

static NSString *const kPyylFontRegistryKey = @"PyylFontRegistry.v1";

static dispatch_queue_t PyylFontQueue(void)
{
  static dispatch_queue_t queue;
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    queue = dispatch_queue_create("club.pyyl.fontloader", DISPATCH_QUEUE_SERIAL);
  });
  return queue;
}

static NSURL *PyylFontSupportDir(void)
{
  NSFileManager *fm = [NSFileManager defaultManager];
  NSURL *base = [[fm URLsForDirectory:NSApplicationSupportDirectory inDomains:NSUserDomainMask] firstObject];
  if (!base) base = [NSURL fileURLWithPath:NSTemporaryDirectory() isDirectory:YES];
  NSURL *dir = [base URLByAppendingPathComponent:@"PyylFonts" isDirectory:YES];
  [fm createDirectoryAtURL:dir withIntermediateDirectories:YES attributes:nil error:nil];
  return dir;
}

static NSString *PyylSafeFontStem(NSString *family)
{
  NSMutableString *out = [NSMutableString string];
  NSCharacterSet *allowed = [NSCharacterSet alphanumericCharacterSet];
  for (NSUInteger i = 0; i < family.length && out.length < 40; i++) {
    unichar ch = [family characterAtIndex:i];
    if ([allowed characterIsMember:ch]) {
      [out appendFormat:@"%C", ch];
    } else if (out.length > 0 && ![out hasSuffix:@"_"]) {
      [out appendString:@"_"];
    }
  }
  NSString *stem = [out stringByTrimmingCharactersInSet:[NSCharacterSet characterSetWithCharactersInString:@"_"]];
  return stem.length ? stem : @"font";
}

static NSString *PyylLocalPath(NSString *input)
{
  NSString *raw = [input isKindOfClass:[NSString class]] ? [input stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]] : @"";
  if (!raw.length) return @"";
  if ([raw hasPrefix:@"file://"]) {
    NSURL *url = [NSURL URLWithString:raw];
    if (url.path.length) return url.path;
    raw = [raw substringFromIndex:@"file://".length];
  }
  if ([raw containsString:@"%"]) {
    NSString *decoded = [raw stringByRemovingPercentEncoding];
    if (decoded.length) raw = decoded;
  }
  return raw;
}

static NSMutableDictionary *PyylReadRegistry(void)
{
  id stored = [[NSUserDefaults standardUserDefaults] objectForKey:kPyylFontRegistryKey];
  if ([stored isKindOfClass:[NSDictionary class]]) {
    return [NSMutableDictionary dictionaryWithDictionary:(NSDictionary *)stored];
  }
  return [NSMutableDictionary dictionary];
}

static void PyylWriteRegistry(NSDictionary *registry)
{
  [[NSUserDefaults standardUserDefaults] setObject:registry forKey:kPyylFontRegistryKey];
  [[NSUserDefaults standardUserDefaults] synchronize];
}

@interface PyylFontLoader ()
+ (NSDictionary *)loadFontSync:(NSString *)family filePath:(NSString *)filePath error:(NSError **)outError;
@end

@implementation PyylFontLoader

RCT_EXPORT_MODULE(PyylFontLoader);

+ (BOOL)requiresMainQueueSetup
{
  return NO;
}

- (dispatch_queue_t)methodQueue
{
  return PyylFontQueue();
}

- (NSArray<NSString *> *)supportedEvents
{
  return @[];
}

+ (NSDictionary *)loadFontSync:(NSString *)familyInput filePath:(NSString *)filePathInput error:(NSError **)outError
{
  NSString *family = [familyInput isKindOfClass:[NSString class]]
    ? [familyInput stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]]
    : @"";
  if (!family.length) {
    if (outError) *outError = [NSError errorWithDomain:@"PyylFontLoader" code:1 userInfo:@{NSLocalizedDescriptionKey: @"字体名称不能为空"}];
    return nil;
  }
  NSFileManager *fm = [NSFileManager defaultManager];
  NSMutableDictionary *registry = PyylReadRegistry();
  NSDictionary *entry = [registry[family] isKindOfClass:[NSDictionary class]] ? registry[family] : nil;

  NSString *sourcePath = PyylLocalPath(filePathInput);
  if (!sourcePath.length || ![fm fileExistsAtPath:sourcePath]) {
    NSString *storedPath = [entry[@"path"] isKindOfClass:[NSString class]] ? entry[@"path"] : @"";
    if (storedPath.length && [fm fileExistsAtPath:storedPath]) {
      sourcePath = storedPath;
    } else {
      if (outError) {
        *outError = [NSError errorWithDomain:@"PyylFontLoader" code:2 userInfo:@{
          NSLocalizedDescriptionKey: [NSString stringWithFormat:@"字体文件不存在：%@", sourcePath.length ? sourcePath : @"(空路径)"],
        }];
      }
      return nil;
    }
  }

  NSString *ext = [[sourcePath pathExtension] lowercaseString];
  if (![ext isEqualToString:@"ttf"] && ![ext isEqualToString:@"otf"]) {
    if (outError) {
      *outError = [NSError errorWithDomain:@"PyylFontLoader" code:3 userInfo:@{NSLocalizedDescriptionKey: @"只支持 TTF / OTF 字体文件"}];
    }
    return nil;
  }
  NSURL *sourceURL = [NSURL fileURLWithPath:sourcePath isDirectory:NO];
  NSArray *descriptors = CFBridgingRelease(CTFontManagerCreateFontDescriptorsFromURL((__bridge CFURLRef)sourceURL));
  if (![descriptors isKindOfClass:[NSArray class]] || descriptors.count == 0) {
    if (outError) {
      *outError = [NSError errorWithDomain:@"PyylFontLoader" code:4 userInfo:@{NSLocalizedDescriptionKey: @"字体文件无法解析（不是有效的 TTF/OTF）"}];
    }
    return nil;
  }

  /* 复制到 Application Support/PyylFonts：选择器返回的临时文件可能在重启后失效。 */
  NSURL *supportDir = PyylFontSupportDir();
  NSData *data = [NSData dataWithContentsOfURL:sourceURL options:NSDataReadingMappedIfSafe error:nil];
  if (!data.length) {
    if (outError) {
      *outError = [NSError errorWithDomain:@"PyylFontLoader" code:5 userInfo:@{NSLocalizedDescriptionKey: @"读取字体文件失败"}];
    }
    return nil;
  }
  NSString *fileName = [NSString stringWithFormat:@"%@-%lu.%@", PyylSafeFontStem(family), (unsigned long)data.length, ext];
  NSURL *savedURL = [supportDir URLByAppendingPathComponent:fileName isDirectory:NO];
  if (![[savedURL path] isEqualToString:sourcePath]) {
    BOOL exists = [fm fileExistsAtPath:savedURL.path];
    if (!exists) {
      NSError *copyError = nil;
      BOOL copied = [fm copyItemAtURL:sourceURL toURL:savedURL error:&copyError];
      if (!copied) {
        if (outError) {
          *outError = [NSError errorWithDomain:@"PyylFontLoader" code:6 userInfo:@{
            NSLocalizedDescriptionKey: [NSString stringWithFormat:@"保存字体失败：%@", copyError.localizedDescription ?: @"未知错误"],
          }];
        }
        return nil;
      }
    }
  }

  CFErrorRef cfError = NULL;
  BOOL registered = CTFontManagerRegisterFontsForURL((__bridge CFURLRef)savedURL, kCTFontManagerScopePersistent, &cfError);
  if (!registered) {
    CFIndex code = cfError ? CFErrorGetCode(cfError) : 0;
    /* kCTFontManagerErrorAlreadyRegistered = 105：重复注册同一字体，幂等成功。 */
    if (code == 105) {
      registered = YES;
    } else {
      NSString *message = cfError
        ? (__bridge_transfer NSString *)CFErrorCopyDescription(cfError)
        : @"字体注册失败";
      if (outError) {
        *outError = [NSError errorWithDomain:@"PyylFontLoader" code:code ?: 7 userInfo:@{NSLocalizedDescriptionKey: message ?: @"字体注册失败"}];
      }
      if (cfError) CFRelease(cfError);
      return nil;
    }
    if (cfError) {
      CFRelease(cfError);
      cfError = NULL;
    }
  }

  CTFontDescriptorRef descriptor = (__bridge CTFontDescriptorRef)descriptors.firstObject;
  NSString *postScriptName = CFBridgingRelease(CTFontDescriptorCopyAttribute(descriptor, kCTFontNameAttribute)) ?: @"";
  NSString *fontFamily = CFBridgingRelease(CTFontDescriptorCopyAttribute(descriptor, kCTFontFamilyNameAttribute)) ?: family;
  NSString *displayName = CFBridgingRelease(CTFontDescriptorCopyAttribute(descriptor, kCTFontDisplayNameAttribute)) ?: fontFamily;
  UIFont *probe = postScriptName.length ? [UIFont fontWithName:postScriptName size:12] : nil;
  if (!probe && fontFamily.length) probe = [UIFont fontWithName:fontFamily size:12];
  if (!probe) {
    if (outError) {
      *outError = [NSError errorWithDomain:@"PyylFontLoader" code:8 userInfo:@{
        NSLocalizedDescriptionKey: [NSString stringWithFormat:@"字体已写入但系统未识别：%@", postScriptName ?: fontFamily],
      }];
    }
    return nil;
  }

  NSDictionary *record = @{
    @"family": family,
    @"fontFamily": fontFamily ?: family,
    @"postScriptName": postScriptName ?: fontFamily ?: family,
    @"displayName": displayName ?: fontFamily ?: family,
    @"path": savedURL.path ?: sourcePath,
    @"registered": @YES,
  };
  registry[family] = record;
  if (fontFamily.length) registry[[@"alias:" stringByAppendingString:fontFamily]] = record;
  if (postScriptName.length) registry[[@"alias:" stringByAppendingString:postScriptName]] = record;
  PyylWriteRegistry(registry);
  return record;
}

RCT_EXPORT_METHOD(loadFont:(NSString *)family
                  filePath:(NSString *)filePath
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
{
  NSError *error = nil;
  NSDictionary *record = [PyylFontLoader loadFontSync:family filePath:filePath error:&error];
  if (!record) {
    reject(@"FONT_LOAD_FAILED", error.localizedDescription ?: @"字体注册失败", error);
    return;
  }
  resolve(record);
}

RCT_EXPORT_METHOD(listFonts:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
{
  NSMutableDictionary *registry = PyylReadRegistry();
  NSMutableArray *out = [NSMutableArray array];
  NSMutableSet *seen = [NSMutableSet set];
  for (id key in registry) {
    if (![key isKindOfClass:[NSString class]] || [(NSString *)key hasPrefix:@"alias:"]) continue;
    id value = registry[key];
    if (![value isKindOfClass:[NSDictionary class]]) continue;
    NSString *path = value[@"path"];
    if (![path isKindOfClass:[NSString class]] || [seen containsObject:path]) continue;
    [seen addObject:path];
    [out addObject:value];
  }
  resolve(out);
}

RCT_EXPORT_METHOD(getFont:(NSString *)family
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
{
  NSMutableDictionary *registry = PyylReadRegistry();
  NSDictionary *record = nil;
  if (family.length) {
    id direct = registry[family];
    if ([direct isKindOfClass:[NSDictionary class]]) record = direct;
  }
  resolve(record ?: @{});
}

@end
