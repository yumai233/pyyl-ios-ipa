//
//  PyylMediaExport.m — FX-2725：导出草稿 ZIP / 预览 PNG 存到手机
//
//  iOS 没有公共 Download 目录：预览图存系统相册（Photos），ZIP 存 App 的
//  Documents/PyylExports，配合 Info.plist 的 UIFileSharingEnabled 在「文件」App 的
//  「引力表盘」里直接可见、可分享。
//
#import "PyylMediaExport.h"
#import <CommonCrypto/CommonDigest.h>
#import <zlib.h>
#import <sys/utsname.h>
#import <SystemConfiguration/SystemConfiguration.h>
@import Photos;
@import UIKit;
@import CoreLocation;
@import CoreBluetooth;

@implementation PyylMediaExport

RCT_EXPORT_MODULE(PyylMediaExport);

+ (BOOL)requiresMainQueueSetup
{
  return NO;
}

RCT_EXPORT_METHOD(saveImage:(NSString *)sourcePath
                  name:(NSString *)displayName
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    NSFileManager *fm = [NSFileManager defaultManager];
    NSString *safeName = displayName.length ? [displayName lastPathComponent] : @"preview.png";
    NSString *folder = [NSTemporaryDirectory() stringByAppendingPathComponent:
      [NSString stringWithFormat:@"pyyl-media-%@", NSUUID.UUID.UUIDString]];
    NSURL *folderURL = [NSURL fileURLWithPath:folder isDirectory:YES];
    NSError *dirError = nil;
    if (![fm createDirectoryAtURL:folderURL withIntermediateDirectories:YES attributes:nil error:&dirError]) {
      reject(@"MEDIA_TEMP_FAILED", [NSString stringWithFormat:@"创建临时目录失败：%@", dirError.localizedDescription ?: @"未知错误"], dirError);
      return;
    }
    NSURL *sourceURL = [NSURL fileURLWithPath:sourcePath];
    NSData *data = [NSData dataWithContentsOfURL:sourceURL options:0 error:nil];
    if (!data.length) {
      [fm removeItemAtURL:folderURL error:nil];
      reject(@"MEDIA_FILE_MISSING", @"导出的预览图文件不存在", nil);
      return;
    }
    NSURL *imageURL = [folderURL URLByAppendingPathComponent:safeName];
    NSError *writeError = nil;
    if (![data writeToURL:imageURL options:NSDataWritingAtomic error:&writeError]) {
      [fm removeItemAtURL:folderURL error:nil];
      reject(@"MEDIA_TEMP_FAILED", [NSString stringWithFormat:@"准备预览图失败：%@", writeError.localizedDescription ?: @"未知错误"], writeError);
      return;
    }
    void (^saveToPhotos)(void) = ^{
      [[PHPhotoLibrary sharedPhotoLibrary] performChanges:^{
        [PHAssetChangeRequest creationRequestForAssetFromImageAtFileURL:imageURL];
      } completionHandler:^(BOOL success, NSError *error) {
        [fm removeItemAtURL:folderURL error:nil];
        if (!success) {
          reject(@"MEDIA_PHOTO_FAILED", [NSString stringWithFormat:@"保存到相册失败：%@", error.localizedDescription ?: @"未知错误"], error);
          return;
        }
        resolve(@{
          @"uri": @"photos://saved",
          @"path": @"photos://saved",
          @"name": safeName,
          @"location": @"相册",
        });
      }];
    };
    if (@available(iOS 14.0, *)) {
      [PHPhotoLibrary requestAuthorizationForAccessLevel:PHAccessLevelAddOnly handler:^(PHAuthorizationStatus status) {
        if (status == PHAuthorizationStatusAuthorized || status == PHAuthorizationStatusLimited) {
          saveToPhotos();
        } else {
          [fm removeItemAtURL:folderURL error:nil];
          reject(@"MEDIA_PHOTO_DENIED", @"没有相册写入权限，请在系统设置中允许访问相册", nil);
        }
      }];
    } else {
      [PHPhotoLibrary requestAuthorization:^(PHAuthorizationStatus status) {
        if (status == PHAuthorizationStatusAuthorized || status == PHAuthorizationStatusLimited) {
          saveToPhotos();
        } else {
          [fm removeItemAtURL:folderURL error:nil];
          reject(@"MEDIA_PHOTO_DENIED", @"没有相册写入权限，请在系统设置中允许访问相册", nil);
        }
      }];
    }
  });
}

RCT_EXPORT_METHOD(saveFile:(NSString *)sourcePath
                  name:(NSString *)displayName
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    NSFileManager *fm = [NSFileManager defaultManager];
    NSString *safeName = displayName.length ? [displayName lastPathComponent] : @"watchface.zip";
    NSArray<NSURL *> *docs = [fm URLsForDirectory:NSDocumentDirectory inDomains:NSUserDomainMask];
    NSURL *docsURL = docs.firstObject;
    if (!docsURL) {
      reject(@"MEDIA_DOCS_MISSING", @"找不到 App 文件目录", nil);
      return;
    }
    NSURL *outDir = [docsURL URLByAppendingPathComponent:@"PyylExports" isDirectory:YES];
    NSError *dirError = nil;
    if (![fm createDirectoryAtURL:outDir withIntermediateDirectories:YES attributes:nil error:&dirError]) {
      reject(@"MEDIA_DOCS_FAILED", [NSString stringWithFormat:@"创建导出目录失败：%@", dirError.localizedDescription ?: @"未知错误"], dirError);
      return;
    }
    NSURL *destURL = [outDir URLByAppendingPathComponent:safeName];
    NSURL *sourceURL = [NSURL fileURLWithPath:sourcePath];
    NSData *data = [NSData dataWithContentsOfURL:sourceURL options:0 error:nil];
    if (!data.length) {
      reject(@"MEDIA_FILE_MISSING", @"导出的草稿 ZIP 文件不存在", nil);
      return;
    }
    if ([fm fileExistsAtPath:destURL.path]) {
      [fm removeItemAtURL:destURL error:nil];
    }
    NSError *copyError = nil;
    if (![data writeToURL:destURL options:NSDataWritingAtomic error:&copyError]) {
      reject(@"MEDIA_COPY_FAILED", [NSString stringWithFormat:@"保存草稿 ZIP 失败：%@", copyError.localizedDescription ?: @"未知错误"], copyError);
      return;
    }
    resolve(@{
      @"uri": destURL.absoluteString,
      @"path": destURL.path,
      @"name": safeName,
      @"location": @"「文件」App › 我的 iPhone › 引力表盘 › PyylExports",
    });
  });
}

#pragma mark - 开发者模式「记录模式」：分享录屏日志文件

static NSString *PyylMachineIdentifier(void)
{
  struct utsname info;
  if (uname(&info) != 0) return @"";
  return [NSString stringWithCString:info.machine encoding:NSUTF8StringEncoding] ?: @"";
}

static NSString *PyylAuthLabel(CLAuthorizationStatus status)
{
  switch (status) {
    case kCLAuthorizationStatusAuthorizedWhenInUse: return @"when_in_use";
    case kCLAuthorizationStatusAuthorizedAlways: return @"always";
    case kCLAuthorizationStatusDenied: return @"denied";
    case kCLAuthorizationStatusRestricted: return @"restricted";
    case kCLAuthorizationStatusNotDetermined: return @"not_determined";
    default: return @"unknown";
  }
}

/** 完整设备诊断信息（本机只读，不联网，不主动触发权限弹窗）。 */
RCT_EXPORT_METHOD(deviceInfo:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  dispatch_async(dispatch_get_main_queue(), ^{
    @try {
      NSMutableDictionary *root = [NSMutableDictionary dictionary];
      root[@"platform"] = @"ios";
      root[@"capturedAt"] = @((long long)([[NSDate date] timeIntervalSince1970] * 1000));

      UIDevice *dev = UIDevice.currentDevice;
      NSDictionary *info = NSBundle.mainBundle.infoDictionary ?: @{};
      NSBundle *bundle = NSBundle.mainBundle;

      NSMutableDictionary *device = [NSMutableDictionary dictionary];
      device[@"name"] = dev.name ?: @"";
      device[@"model"] = dev.model ?: @"";
      device[@"localizedModel"] = dev.localizedModel ?: @"";
      device[@"systemName"] = dev.systemName ?: @"";
      device[@"systemVersion"] = dev.systemVersion ?: @"";
      device[@"machine"] = PyylMachineIdentifier();
      device[@"idiom"] = dev.userInterfaceIdiom == UIUserInterfaceIdiomPad ? @"pad" : (dev.userInterfaceIdiom == UIUserInterfaceIdiomPhone ? @"phone" : @"other");
      device[@"locale"] = NSLocale.currentLocale.localeIdentifier ?: @"";
      device[@"preferredLanguages"] = [NSLocale preferredLanguages] ?: @[];
      device[@"timezone"] = NSTimeZone.localTimeZone.name ?: @"";
      NSString *timeTemplate = [NSDateFormatter dateFormatFromTemplate:@"j" options:0 locale:NSLocale.currentLocale] ?: @"";
      device[@"is24Hour"] = @([timeTemplate rangeOfString:@"H"].location != NSNotFound || [timeTemplate rangeOfString:@"k"].location != NSNotFound);
      root[@"device"] = device;

      NSMutableDictionary *app = [NSMutableDictionary dictionary];
      app[@"bundleId"] = bundle.bundleIdentifier ?: @"";
      app[@"versionName"] = info[@"CFBundleShortVersionString"] ?: @"";
      app[@"buildNumber"] = info[@"CFBundleVersion"] ?: @"";
      root[@"app"] = app;

      UIScreen *screen = UIScreen.mainScreen;
      NSMutableDictionary *display = [NSMutableDictionary dictionary];
      display[@"boundsWidth"] = @(screen.bounds.size.width);
      display[@"boundsHeight"] = @(screen.bounds.size.height);
      display[@"nativeWidth"] = @(screen.nativeBounds.size.width);
      display[@"nativeHeight"] = @(screen.nativeBounds.size.height);
      display[@"scale"] = @(screen.scale);
      display[@"nativeScale"] = @(screen.nativeScale);
      display[@"brightness"] = @(screen.brightness);
      root[@"display"] = display;

      NSMutableDictionary *battery = [NSMutableDictionary dictionary];
      BOOL prevMonitoring = dev.batteryMonitoringEnabled;
      dev.batteryMonitoringEnabled = YES;
      float level = dev.batteryLevel;
      UIDeviceBatteryState bstate = dev.batteryState;
      dev.batteryMonitoringEnabled = prevMonitoring;
      battery[@"level"] = @(level);
      battery[@"levelPct"] = level >= 0 ? @((int)round(level * 100.0)) : @(-1);
      battery[@"state"] = bstate == UIDeviceBatteryStateCharging ? @"charging" : (bstate == UIDeviceBatteryStateFull ? @"full" : (bstate == UIDeviceBatteryStateUnplugged ? @"unplugged" : @"unknown"));
      battery[@"lowPowerMode"] = @(NSProcessInfo.processInfo.lowPowerModeEnabled);
      battery[@"thermalState"] = @(NSProcessInfo.processInfo.thermalState);
      root[@"battery"] = battery;

      NSMutableDictionary *memory = [NSMutableDictionary dictionary];
      memory[@"physicalMemoryMb"] = @(NSProcessInfo.processInfo.physicalMemory / (1024ULL * 1024ULL));
      memory[@"processorCount"] = @(NSProcessInfo.processInfo.processorCount);
      memory[@"activeProcessorCount"] = @(NSProcessInfo.processInfo.activeProcessorCount);
      memory[@"systemUptimeSec"] = @(NSProcessInfo.processInfo.systemUptime);
      memory[@"osVersionString"] = NSProcessInfo.processInfo.operatingSystemVersionString ?: @"";
      root[@"memory"] = memory;

      NSMutableDictionary *storage = [NSMutableDictionary dictionary];
      NSDictionary *fs = [[NSFileManager defaultManager] attributesOfFileSystemForPath:NSHomeDirectory() error:nil];
      if (fs) {
        NSNumber *total = fs[NSFileSystemSize];
        NSNumber *freeBytes = fs[NSFileSystemFreeSize];
        if (total) storage[@"totalMb"] = @([total unsignedLongLongValue] / (1024ULL * 1024ULL));
        if (freeBytes) storage[@"freeMb"] = @([freeBytes unsignedLongLongValue] / (1024ULL * 1024ULL));
      }
      root[@"storage"] = storage;

      NSMutableDictionary *privacy = [NSMutableDictionary dictionary];
      privacy[@"locationServicesEnabled"] = @([CLLocationManager locationServicesEnabled]);
      privacy[@"locationAuthorization"] = PyylAuthLabel([CLLocationManager authorizationStatus]);
      CBManagerAuthorization ba = [CBCentralManager authorization];
      privacy[@"bluetoothAuthorization"] = ba == CBManagerAuthorizationAllowedAlways ? @"allowed" :
        (ba == CBManagerAuthorizationDenied ? @"denied" : (ba == CBManagerAuthorizationRestricted ? @"restricted" : @"not_determined"));
      root[@"permissions"] = privacy;

      NSMutableDictionary *network = [NSMutableDictionary dictionary];
      SCNetworkReachabilityRef reach = SCNetworkReachabilityCreateWithName(kCFAllocatorDefault, "www.baidu.com");
      if (reach) {
        SCNetworkReachabilityFlags flags = 0;
        BOOL ok = SCNetworkReachabilityGetFlags(reach, &flags);
        BOOL reachable = ok && (flags & kSCNetworkFlagsReachable) && !(flags & kSCNetworkFlagsConnectionRequired);
        BOOL isWWAN = (flags & kSCNetworkReachabilityFlagsIsWWAN) != 0;
        network[@"reachable"] = @(reachable);
        network[@"connectionRequired"] = @((flags & kSCNetworkFlagsConnectionRequired) != 0);
        network[@"typeLabel"] = reachable ? (isWWAN ? @"蜂窝移动网络" : @"WiFi/有线") : @"无网络";
        CFRelease(reach);
      } else {
        network[@"typeLabel"] = @"未知";
      }
      root[@"network"] = network;

      UIApplication *ui = UIApplication.sharedApplication;
      NSMutableDictionary *apps = [NSMutableDictionary dictionary];
      BOOL corosOpen = [ui canOpenURL:[NSURL URLWithString:@"coros://"]];
      apps[@"iosCorosSchemeOpenable"] = @(corosOpen);
      apps[@"corosInstalled"] = @"unknown";
      apps[@"note"] = @"iOS 不允许读取已安装 App 列表；corosSchemeOpenable 仅表示能打开 coros://，不代表一定安装了高驰 App";
      apps[@"wechatOpenable"] = @([ui canOpenURL:[NSURL URLWithString:@"weixin://"]]);
      apps[@"douyinOpenable"] = @([ui canOpenURL:[NSURL URLWithString:@"snssdk1128://"]]);
      root[@"apps"] = apps;

      resolve(root);
    } @catch (NSException *ex) {
      reject(@"DEVICE_INFO_FAILED", [NSString stringWithFormat:@"读取设备诊断信息失败：%@", ex.reason ?: @"未知错误"], nil);
    }
  });
}

RCT_EXPORT_METHOD(shareFile:(NSString *)sourcePath
                  displayName:(NSString *)displayName
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  (void)displayName;
  dispatch_async(dispatch_get_main_queue(), ^{
    NSString *path = [sourcePath stringByReplacingOccurrencesOfString:@"file://" withString:@""];
    if (!path.length || ![[NSFileManager defaultManager] fileExistsAtPath:path]) {
      reject(@"MEDIA_SHARE_MISSING", @"日志文件不存在", nil);
      return;
    }
    NSURL *url = [NSURL fileURLWithPath:path];
    UIActivityViewController *vc = [[UIActivityViewController alloc] initWithActivityItems:@[url] applicationActivities:nil];
    UIViewController *top = UIApplication.sharedApplication.keyWindow.rootViewController;
    while (top.presentedViewController) top = top.presentedViewController;
    if (!top) {
      reject(@"MEDIA_SHARE_NO_UI", @"找不到当前页面", nil);
      return;
    }
    if (vc.popoverPresentationController) {
      vc.popoverPresentationController.sourceView = top.view;
      vc.popoverPresentationController.sourceRect = CGRectMake(top.view.bounds.size.width / 2.0, top.view.bounds.size.height / 2.0, 1, 1);
    }
    [top presentViewController:vc animated:YES completion:nil];
    resolve(@{@"shared": @YES});
  });
}

#pragma mark - P0 FX-2727 平台压缩能力（后台 zlib + 相册照片优化副本）

static NSString *PyylSha256Hex(NSData *data) {
  unsigned char digest[CC_SHA256_DIGEST_LENGTH];
  CC_SHA256(data.bytes, (CC_LONG)data.length, digest);
  NSMutableString *out = [NSMutableString stringWithCapacity:CC_SHA256_DIGEST_LENGTH * 2];
  for (int i = 0; i < CC_SHA256_DIGEST_LENGTH; i++) [out appendFormat:@"%02x", digest[i]];
  return out;
}

static NSData *PyylZlibDeflate(NSData *input, int level, NSError **error) {
  z_stream stream;
  memset(&stream, 0, sizeof(stream));
  int rc = deflateInit2(&stream, level, Z_DEFLATED, MAX_WBITS, 8, Z_DEFAULT_STRATEGY);
  if (rc != Z_OK) {
    if (error) *error = [NSError errorWithDomain:@"PyylCompression" code:rc userInfo:@{NSLocalizedDescriptionKey: @"deflateInit2 失败"}];
    return nil;
  }
  NSMutableData *out = [NSMutableData dataWithLength:NSMaxRange(NSMakeRange(0, MAX((NSUInteger)256, input.length / 2)))];
  stream.next_in = (Bytef *)input.bytes;
  stream.avail_in = (uInt)input.length;
  int status = Z_OK;
  do {
    if (stream.total_out >= out.length) [out increaseLengthBy:32 * 1024];
    stream.next_out = (Bytef *)out.mutableBytes + stream.total_out;
    stream.avail_out = (uInt)(out.length - stream.total_out);
    status = deflate(&stream, Z_FINISH);
  } while (status == Z_OK);
  deflateEnd(&stream);
  if (status != Z_STREAM_END) {
    if (error) *error = [NSError errorWithDomain:@"PyylCompression" code:status userInfo:@{NSLocalizedDescriptionKey: @"压缩失败"}];
    return nil;
  }
  out.length = stream.total_out;
  return out;
}

static NSData *PyylZlibInflate(NSData *input, NSUInteger maxOutput, NSError **error) {
  z_stream stream;
  memset(&stream, 0, sizeof(stream));
  int rc = inflateInit2(&stream, MAX_WBITS);
  if (rc != Z_OK) {
    if (error) *error = [NSError errorWithDomain:@"PyylCompression" code:rc userInfo:@{NSLocalizedDescriptionKey: @"inflateInit2 失败"}];
    return nil;
  }
  NSUInteger cap = maxOutput > 0 ? maxOutput : (256u * 1024u * 1024u);
  NSMutableData *out = [NSMutableData dataWithLength:MIN(cap, (NSUInteger)64 * 1024)];
  stream.next_in = (Bytef *)input.bytes;
  stream.avail_in = (uInt)input.length;
  int status = Z_OK;
  do {
    if (stream.total_out >= cap) {
      inflateEnd(&stream);
      if (error) *error = [NSError errorWithDomain:@"PyylCompression" code:-2 userInfo:@{NSLocalizedDescriptionKey: @"解压输出超过上限"}];
      return nil;
    }
    if (stream.total_out >= out.length) {
      NSUInteger grow = MIN(cap - stream.total_out, (NSUInteger)64 * 1024);
      [out increaseLengthBy:grow];
    }
    stream.next_out = (Bytef *)out.mutableBytes + stream.total_out;
    stream.avail_out = (uInt)MIN(out.length - stream.total_out, cap - stream.total_out);
    status = inflate(&stream, Z_NO_FLUSH);
  } while (status == Z_OK);
  inflateEnd(&stream);
  if (status != Z_STREAM_END) {
    if (error) *error = [NSError errorWithDomain:@"PyylCompression" code:status userInfo:@{NSLocalizedDescriptionKey: @"解压失败"}];
    return nil;
  }
  out.length = stream.total_out;
  return out;
}

RCT_EXPORT_METHOD(zlibDeflateBase64:(NSString *)base64
                  level:(double)level
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    NSData *input = [[NSData alloc] initWithBase64EncodedString:base64 options:NSDataBase64DecodingIgnoreUnknownCharacters];
    if (!input) { reject(@"ZLIB_INPUT_INVALID", @"压缩输入不是有效 base64", nil); return; }
    int lv = MAX(1, MIN(9, (int)level));
    NSError *error = nil;
    NSData *out = PyylZlibDeflate(input, lv, &error);
    if (!out) { reject(@"ZLIB_DEFLATE_FAILED", error.localizedDescription ?: @"压缩失败", error); return; }
    resolve([out base64EncodedStringWithOptions:0]);
  });
}

RCT_EXPORT_METHOD(zlibInflateBase64:(NSString *)base64
                  maxOutput:(double)maxOutput
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    NSData *input = [[NSData alloc] initWithBase64EncodedString:base64 options:NSDataBase64DecodingIgnoreUnknownCharacters];
    if (!input) { reject(@"ZLIB_INPUT_INVALID", @"解压输入不是有效 base64", nil); return; }
    NSError *error = nil;
    NSData *out = PyylZlibInflate(input, maxOutput > 0 ? (NSUInteger)maxOutput : 0, &error);
    if (!out) { reject(@"ZLIB_INFLATE_FAILED", error.localizedDescription ?: @"解压失败", error); return; }
    resolve([out base64EncodedStringWithOptions:0]);
  });
}

static NSData *PyylReadImageInput(NSString *input) {
  if ([input hasPrefix:@"data:"]) {
    NSRange comma = [input rangeOfString:@","];
    if (comma.location == NSNotFound) return nil;
    return [[NSData alloc] initWithBase64EncodedString:[input substringFromIndex:comma.location + 1] options:NSDataBase64DecodingIgnoreUnknownCharacters];
  }
  NSString *path = [input hasPrefix:@"file://"] ? [NSURL URLWithString:input].path : input;
  return [NSData dataWithContentsOfFile:path];
}

RCT_EXPORT_METHOD(optimizeImage:(NSString *)input
                  kind:(NSString *)kind
                  maxSize:(double)maxSize
                  format:(NSString *)format
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    NSTimeInterval t0 = [[NSDate date] timeIntervalSince1970];
    NSData *original = PyylReadImageInput(input);
    if (!original.length) { reject(@"IMAGE_INPUT_MISSING", @"没有图片或文件不存在", nil); return; }
    UIImage *image = [UIImage imageWithData:original];
    if (!image) { reject(@"IMAGE_DECODE_FAILED", @"图片解码失败", nil); return; }
    NSUInteger target = (NSUInteger)MAX(64, MIN(2048, (int)maxSize));
    CGFloat maxDim = MAX(image.size.width, image.size.height);
    CGSize size = image.size;
    if (maxDim > target && maxDim > 0) {
      CGFloat scale = target / maxDim;
      size = CGSizeMake(MAX(1, round(image.size.width * scale)), MAX(1, round(image.size.height * scale)));
    }
    CGImageAlphaInfo alphaInfo = CGImageGetAlphaInfo(image.CGImage);
    BOOL hasAlpha = alphaInfo != kCGImageAlphaNone && alphaInfo != kCGImageAlphaNoneSkipLast && alphaInfo != kCGImageAlphaNoneSkipFirst;
    BOOL wantPng = [[format lowercaseString] isEqualToString:@"png"] || hasAlpha;
    UIGraphicsImageRendererFormat *renderFormat = [UIGraphicsImageRendererFormat defaultFormat];
    renderFormat.scale = 1.0;
    renderFormat.opaque = !wantPng;
    UIGraphicsImageRenderer *renderer = [[UIGraphicsImageRenderer alloc] initWithSize:size format:renderFormat];
    UIImage *scaled = [renderer imageWithActions:^(UIGraphicsImageRendererContext *ctx) {
      [image drawInRect:CGRectMake(0, 0, size.width, size.height)];
    }];
    NSData *bytes = wantPng ? UIImagePNGRepresentation(scaled) : UIImageJPEGRepresentation(scaled, 0.92);
    if (!bytes.length) { reject(@"IMAGE_ENCODE_FAILED", @"图片编码失败", nil); return; }
    NSString *digest = PyylSha256Hex(bytes);
    NSString *ext = wantPng ? @"png" : @"jpg";
    NSFileManager *fm = [NSFileManager defaultManager];
    NSURL *cache = [[fm URLsForDirectory:NSCachesDirectory inDomains:NSUserDomainMask] firstObject];
    NSURL *dir = [cache URLByAppendingPathComponent:@"pyyl-assets-opt" isDirectory:YES];
    NSError *dirError = nil;
    if (![fm createDirectoryAtURL:dir withIntermediateDirectories:YES attributes:nil error:&dirError]) {
      reject(@"IMAGE_CACHE_FAILED", dirError.localizedDescription ?: @"创建缓存目录失败", dirError);
      return;
    }
    NSURL *file = [dir URLByAppendingPathComponent:[NSString stringWithFormat:@"%@.%@", digest, ext]];
    BOOL cacheHit = NO;
    NSData *existing = [NSData dataWithContentsOfURL:file];
    if (existing.length == bytes.length && [PyylSha256Hex(existing) isEqualToString:digest]) cacheHit = YES;
    if (!cacheHit) {
      NSError *writeError = nil;
      if (![bytes writeToURL:file options:NSDataWritingAtomic error:&writeError]) {
        reject(@"IMAGE_CACHE_FAILED", writeError.localizedDescription ?: @"写入优化缓存失败", writeError);
        return;
      }
    }
    resolve(@{
      @"uri": file.absoluteString,
      @"path": file.path,
      @"width": @((int)round(size.width)),
      @"height": @((int)round(size.height)),
      @"size": @(bytes.length),
      @"originalSize": @(original.length),
      @"optimizedBytes": @(bytes.length),
      @"sha256": digest,
      @"format": ext,
      @"cacheHit": @(cacheHit),
      @"elapsedMs": @((long)(([[NSDate date] timeIntervalSince1970] - t0) * 1000)),
      @"kind": kind ?: @"",
    });
  });
}


@end