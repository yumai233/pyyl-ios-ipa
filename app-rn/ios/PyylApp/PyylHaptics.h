//
//  PyylHaptics.h — 引力表盘 iOS 原生触感（系统 feedback generator，不依赖第三方库）
//
#import <React/RCTBridgeModule.h>

@interface PyylHaptics : NSObject <RCTBridgeModule>
+ (void)selection;
+ (void)impactLight;
+ (void)impactMedium;
+ (void)notifySuccess;
+ (void)notifyWarning;
+ (void)notifyError;
@end
