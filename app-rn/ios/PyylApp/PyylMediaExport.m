//
//  PyylMediaExport.m — FX-2725：导出草稿 ZIP / 预览 PNG 存到手机
//
//  iOS 没有公共 Download 目录：预览图存系统相册（Photos），ZIP 存 App 的
//  Documents/PyylExports，配合 Info.plist 的 UIFileSharingEnabled 在「文件」App 的
//  「引力表盘」里直接可见、可分享。
//
#import "PyylMediaExport.h"
@import Photos;
@import UIKit;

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

@end