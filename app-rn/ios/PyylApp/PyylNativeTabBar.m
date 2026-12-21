//
//  PyylNativeTabBar.m — 引力表盘 iOS 原生底部 TabBar（UIKit 系统控件）
//
//  替换 iOS 端 RN 自绘胶囊 + 自绘模糊层：
//    · 使用真正的 UIKit UITabBar（系统选中动画 / 系统材质，iOS 26 上由系统提供 Liquid Glass）；
//    · 图标由现有 Tabler 图标离线转成单色模板图片（Images.xcassets），保留跨端图标一致；
//    · 选中反馈由 PyylHaptics 触发 UISelectionFeedbackGenerator；
//    · 中间「创作」项只发事件给 JS 打开创作浮层，不改变当前选中 tab，保持现有栏目与业务逻辑。
//
#import <UIKit/UIKit.h>
#import <React/RCTViewManager.h>
#import <React/RCTConvert.h>
#import <React/RCTComponent.h>
#import "PyylHaptics.h"

@interface PyylTabBarHostView : UIView <UITabBarDelegate>
@property (nonatomic, strong) UITabBar *tabBar;
@property (nonatomic, copy) NSArray<NSDictionary *> *items;
@property (nonatomic, copy) NSString *selectedKey;
@property (nonatomic, strong) UIColor *accentColor;
@property (nonatomic, strong) UIColor *mutedColor;
@property (nonatomic, copy) RCTBubblingEventBlock onSelect;
@end

@implementation PyylTabBarHostView

- (instancetype)initWithFrame:(CGRect)frame
{
  self = [super initWithFrame:frame];
  if (self) {
    _items = @[];
    _selectedKey = @"";
    _tabBar = [[UITabBar alloc] initWithFrame:self.bounds];
    _tabBar.delegate = self;
    _tabBar.translucent = YES;
    _tabBar.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
    _tabBar.accessibilityIdentifier = @"pyyl-native-tab-bar";
    if (@available(iOS 10.0, *)) {
      _tabBar.unselectedItemTintColor = [UIColor colorWithRed:0.545 green:0.498 blue:0.467 alpha:1.0];
    }
    _tabBar.tintColor = [UIColor colorWithRed:1.0 green:0.353 blue:0.122 alpha:1.0];
    self.backgroundColor = [UIColor clearColor];
    _tabBar.backgroundColor = [UIColor clearColor];
    [self addSubview:_tabBar];
  }
  return self;
}

- (void)layoutSubviews
{
  [super layoutSubviews];
  /* 让系统 UITabBar 自己处理 49pt 内容区 + 底部安全区与系统材质。 */
  self.tabBar.frame = self.bounds;
}

- (void)safeAreaInsetsDidChange
{
  [super safeAreaInsetsDidChange];
  [self setNeedsLayout];
}

- (void)didMoveToWindow
{
  [super didMoveToWindow];
  if (self.window) {
    [self setNeedsLayout];
  }
}

- (void)setAccentColor:(UIColor *)accentColor
{
  _accentColor = accentColor;
  if (accentColor) self.tabBar.tintColor = accentColor;
}

- (void)setMutedColor:(UIColor *)mutedColor
{
  _mutedColor = mutedColor;
  if (mutedColor) self.tabBar.unselectedItemTintColor = mutedColor;
}

- (void)setItems:(NSArray<NSDictionary *> *)items
{
  NSArray *next = [items isKindOfClass:[NSArray class]] ? items : @[];
  if (_items == next || [_items isEqualToArray:next]) {
    return;
  }
  _items = [next copy];
  [self rebuildItems];
}

- (void)setSelectedKey:(NSString *)selectedKey
{
  NSString *next = [selectedKey isKindOfClass:[NSString class]] ? selectedKey : @"";
  if (_selectedKey == next || [_selectedKey isEqualToString:next]) {
    return;
  }
  _selectedKey = [next copy];
  [self syncSelection];
}

- (void)rebuildItems
{
  NSMutableArray<UITabBarItem *> *barItems = [NSMutableArray arrayWithCapacity:self.items.count];
  for (NSDictionary *item in self.items) {
    if (![item isKindOfClass:[NSDictionary class]]) continue;
    NSString *label = [item[@"label"] isKindOfClass:[NSString class]] ? item[@"label"] : @"";
    NSString *asset = [item[@"asset"] isKindOfClass:[NSString class]] ? item[@"asset"] : @"";
    UIImage *image = nil;
    if (asset.length) {
      image = [UIImage imageNamed:asset];
      if (image) image = [image imageWithRenderingMode:UIImageRenderingModeAlwaysTemplate];
    }
    UITabBarItem *tabItem = [[UITabBarItem alloc] initWithTitle:label image:image selectedImage:nil];
    tabItem.accessibilityIdentifier = [item[@"key"] isKindOfClass:[NSString class]] ? item[@"key"] : label;
    if (@available(iOS 13.0, *)) {
      /* 使用系统默认 tab bar item 字体/间距；品牌色只通过 tintColor / unselectedItemTintColor 表达。 */
      tabItem.titlePositionAdjustment = UIOffsetMake(0, -1);
    }
    [barItems addObject:tabItem];
  }
  self.tabBar.items = barItems;
  [self syncSelection];
}

- (void)syncSelection
{
  if (!self.selectedKey.length || !self.tabBar.items.count) return;
  NSUInteger targetIndex = NSNotFound;
  for (NSUInteger i = 0; i < self.items.count; i++) {
    NSDictionary *item = self.items[i];
    if ([item isKindOfClass:[NSDictionary class]] && [item[@"key"] isEqual:self.selectedKey]) {
      targetIndex = i;
      break;
    }
  }
  if (targetIndex == NSNotFound || targetIndex >= self.tabBar.items.count) return;
  UITabBarItem *target = self.tabBar.items[targetIndex];
  if (self.tabBar.selectedItem != target) {
    self.tabBar.selectedItem = target;
  }
}

- (void)tabBar:(UITabBar *)tabBar didSelectItem:(UITabBarItem *)item
{
  NSUInteger index = [tabBar.items indexOfObject:item];
  if (index == NSNotFound || index >= self.items.count) return;
  NSDictionary *info = self.items[index];
  if (![info isKindOfClass:[NSDictionary class]]) return;
  NSString *key = [info[@"key"] isKindOfClass:[NSString class]] ? info[@"key"] : @"";
  if (!key.length) return;
  BOOL isCreate = [key isEqualToString:@"Create"];
  [PyylHaptics selection];
  if (!isCreate) {
    /* 原生选中态由 UITabBar 自身维护；记录目标供 JS 异步回写时保持一致。 */
    self.selectedKey = key;
  }
  if (self.onSelect) {
    self.onSelect(@{@"key": key});
  }
  if (isCreate) {
    /* 创作用于打开创作浮层，不切换当前栏目。 */
    [self syncSelection];
  }
}

@end

@interface PyylNativeTabBarManager : RCTViewManager
@end

@implementation PyylNativeTabBarManager

RCT_EXPORT_MODULE(PyylNativeTabBar)

+ (BOOL)requiresMainQueueSetup
{
  return YES;
}

- (UIView *)view
{
  return [[PyylTabBarHostView alloc] initWithFrame:CGRectZero];
}

RCT_EXPORT_VIEW_PROPERTY(items, NSArray)
RCT_EXPORT_VIEW_PROPERTY(selectedKey, NSString)
RCT_EXPORT_VIEW_PROPERTY(onSelect, RCTBubblingEventBlock)

RCT_CUSTOM_VIEW_PROPERTY(accentColor, UIColor, PyylTabBarHostView)
{
  view.accentColor = json ? [RCTConvert UIColor:json] : nil;
}

RCT_CUSTOM_VIEW_PROPERTY(mutedColor, UIColor, PyylTabBarHostView)
{
  view.mutedColor = json ? [RCTConvert UIColor:json] : nil;
}

@end
