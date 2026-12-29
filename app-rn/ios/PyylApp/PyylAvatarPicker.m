//
//  PyylAvatarPicker.m — 更换头像：调用系统相册 + 系统原生裁剪编辑器
//
//  iOS 的 UIImagePickerController 在 allowsEditing=YES 时会进入系统自带的
//  方形裁剪界面（拖动/缩放选要保留的位置）；确定后把裁剪结果压成 512×512 JPEG
//  临时文件回给 JS，后续沿用 PyylImageTone.optimizeImage 压到头像尺寸。
//
#import "PyylAvatarPicker.h"
#import <React/RCTUtils.h>

@implementation PyylAvatarPicker {
  RCTPromiseResolveBlock _resolve;
  RCTPromiseRejectBlock _reject;
}

RCT_EXPORT_MODULE(PyylAvatarPicker);

+ (BOOL)requiresMainQueueSetup
{
  return NO;
}

- (dispatch_queue_t)methodQueue
{
  return dispatch_get_main_queue();
}

static UIViewController *PyylTopViewController(void)
{
  UIWindow *keyWindow = nil;
  if (@available(iOS 13.0, *)) {
    for (UIScene *scene in UIApplication.sharedApplication.connectedScenes) {
      if (scene.activationState != UISceneActivationStateForegroundActive) continue;
      if (![scene isKindOfClass:[UIWindowScene class]]) continue;
      for (UIWindow *window in ((UIWindowScene *)scene).windows) {
        if (window.isKeyWindow) { keyWindow = window; break; }
      }
      if (keyWindow) break;
    }
  }
  if (!keyWindow) {
    keyWindow = UIApplication.sharedApplication.windows.firstObject;
  }
  UIViewController *vc = keyWindow.rootViewController;
  while (vc.presentedViewController) {
    vc = vc.presentedViewController;
  }
  return vc;
}

static UIImage *PyylSquareAvatarImage(UIImage *image, CGFloat side)
{
  if (!image) return nil;
  UIGraphicsImageRendererFormat *fmt = [UIGraphicsImageRendererFormat defaultFormat];
  fmt.scale = 1.0;
  fmt.opaque = YES;
  UIGraphicsImageRenderer *renderer = [[UIGraphicsImageRenderer alloc]
    initWithSize:CGSizeMake(side, side) format:fmt];
  return [renderer imageWithActions:^(UIGraphicsImageRendererContext *ctx) {
    CGSize s = image.size;
    if (s.width <= 0 || s.height <= 0) return;
    /* 系统裁剪结果本来就是正方形；若兜底拿到原图，这里按居中 aspect-fill 裁成正方形。 */
    CGFloat scale = MAX(side / s.width, side / s.height);
    CGFloat dw = s.width * scale;
    CGFloat dh = s.height * scale;
    [image drawInRect:CGRectMake((side - dw) / 2.0, (side - dh) / 2.0, dw, dh)];
  }];
}

RCT_EXPORT_METHOD(pickAndCrop:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  if (_resolve || _reject) {
    reject(@"AVATAR_BUSY", @"正在选择头像，请稍候", nil);
    return;
  }
  UIViewController *top = PyylTopViewController();
  if (!top || !top.view.window) {
    reject(@"AVATAR_NO_VC", @"当前页面不可用，请稍后再试", nil);
    return;
  }
  _resolve = [resolve copy];
  _reject = [reject copy];

  UIImagePickerController *picker = [[UIImagePickerController alloc] init];
  picker.sourceType = UIImagePickerControllerSourceTypePhotoLibrary;
  picker.mediaTypes = @[@"public.image"];
  /* iOS 系统原生裁剪界面：用户自己拖动/缩放选择保留位置。 */
  picker.allowsEditing = YES;
  picker.modalPresentationStyle = UIModalPresentationFullScreen;
  picker.delegate = self;
  [top presentViewController:picker animated:YES completion:nil];
}

- (void)finishResolve:(id)result
{
  RCTPromiseResolveBlock resolve = _resolve;
  _resolve = nil;
  _reject = nil;
  if (resolve) resolve(result);
}

- (void)finishReject:(NSString *)code message:(NSString *)message error:(NSError *)error
{
  RCTPromiseRejectBlock reject = _reject;
  _resolve = nil;
  _reject = nil;
  if (reject) reject(code, message, error);
}

- (void)imagePickerControllerDidCancel:(UIImagePickerController *)picker
{
  [picker dismissViewControllerAnimated:YES completion:^{
    [self finishResolve:@{@"didCancel": @YES}];
  }];
}

- (void)imagePickerController:(UIImagePickerController *)picker
didFinishPickingMediaWithInfo:(NSDictionary<UIImagePickerControllerInfoKey, id> *)info
{
  UIImage *picked = info[UIImagePickerControllerEditedImage];
  if (!picked) picked = info[UIImagePickerControllerOriginalImage];
  [picker dismissViewControllerAnimated:YES completion:^{
    if (!picked) {
      [self finishReject:@"AVATAR_EMPTY" message:@"没有拿到裁剪后的图片" error:nil];
      return;
    }
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
      @autoreleasepool {
        UIImage *square = PyylSquareAvatarImage(picked, 512.0);
        NSData *bytes = square ? UIImageJPEGRepresentation(square, 0.85) : nil;
        if (!bytes.length) {
          [self finishReject:@"AVATAR_ENCODE_FAILED" message:@"头像处理失败，请换一张图片" error:nil];
          return;
        }
        NSString *fileName = [NSString stringWithFormat:@"pyyl-avatar-%@.jpg", NSUUID.UUID.UUIDString];
        NSString *path = [NSTemporaryDirectory() stringByAppendingPathComponent:fileName];
        NSError *writeError = nil;
        if (![bytes writeToFile:path options:NSDataWritingAtomic error:&writeError]) {
          [self finishReject:@"AVATAR_WRITE_FAILED"
                     message:[NSString stringWithFormat:@"保存裁剪头像失败：%@", writeError.localizedDescription ?: @"未知错误"]
                       error:writeError];
          return;
        }
        [self finishResolve:@{
          @"uri": [@"file://" stringByAppendingString:path],
          @"path": path,
          @"type": @"image/jpeg",
          @"fileName": fileName,
          @"width": @(512),
          @"height": @(512),
        }];
      }
    });
  }];
}

@end