//
//  PyylHaptics.m — 引力表盘 iOS 原生触感模块
//
//  iOS 上没有 Android 的 VibrationEffect；Tab 选中、轻操作统一走系统 feedback generator。
//  原生 UITabBar 的选中反馈在 PyylNativeTabBar 里直接调用这里的 +selection，
//  不在 JS 高频路径里额外跨桥。所有调用都切主线程，避免后台线程操作 UIKit。
//
#import "PyylHaptics.h"
#import <UIKit/UIKit.h>

@implementation PyylHaptics

RCT_EXPORT_MODULE(PyylHaptics);

+ (BOOL)requiresMainQueueSetup
{
  return NO;
}

+ (void)runOnMain:(dispatch_block_t)block
{
  if ([NSThread isMainThread]) {
    block();
  } else {
    dispatch_async(dispatch_get_main_queue(), block);
  }
}

+ (void)selection
{
  [self runOnMain:^{
    UISelectionFeedbackGenerator *generator = [[UISelectionFeedbackGenerator alloc] init];
    [generator prepare];
    [generator selectionChanged];
  }];
}

+ (void)impactLight
{
  [self runOnMain:^{
    UIImpactFeedbackGenerator *generator = [[UIImpactFeedbackGenerator alloc] initWithStyle:UIImpactFeedbackStyleLight];
    [generator prepare];
    [generator impactOccurred];
  }];
}

+ (void)impactMedium
{
  [self runOnMain:^{
    UIImpactFeedbackGenerator *generator = [[UIImpactFeedbackGenerator alloc] initWithStyle:UIImpactFeedbackStyleMedium];
    [generator prepare];
    [generator impactOccurred];
  }];
}

+ (void)notifySuccess
{
  [self runOnMain:^{
    UINotificationFeedbackGenerator *generator = [[UINotificationFeedbackGenerator alloc] init];
    [generator prepare];
    [generator notificationOccurred:UINotificationFeedbackTypeSuccess];
  }];
}

+ (void)notifyWarning
{
  [self runOnMain:^{
    UINotificationFeedbackGenerator *generator = [[UINotificationFeedbackGenerator alloc] init];
    [generator prepare];
    [generator notificationOccurred:UINotificationFeedbackTypeWarning];
  }];
}

+ (void)notifyError
{
  [self runOnMain:^{
    UINotificationFeedbackGenerator *generator = [[UINotificationFeedbackGenerator alloc] init];
    [generator prepare];
    [generator notificationOccurred:UINotificationFeedbackTypeError];
  }];
}

RCT_EXPORT_METHOD(selection:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
{
  [PyylHaptics selection];
  resolve(@YES);
}

RCT_EXPORT_METHOD(impactLight:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
{
  [PyylHaptics impactLight];
  resolve(@YES);
}

RCT_EXPORT_METHOD(impactMedium:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
{
  [PyylHaptics impactMedium];
  resolve(@YES);
}

RCT_EXPORT_METHOD(notifySuccess:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
{
  [PyylHaptics notifySuccess];
  resolve(@YES);
}

RCT_EXPORT_METHOD(notifyWarning:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
{
  [PyylHaptics notifyWarning];
  resolve(@YES);
}

RCT_EXPORT_METHOD(notifyError:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
{
  [PyylHaptics notifyError];
  resolve(@YES);
}

@end
