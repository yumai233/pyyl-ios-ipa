//
//  BondedBle.m —— FX-2228：iOS 端「系统里已经连着的手表」。
//
//  iOS 没有 bondedDevices；等价的 API 是 retrieveConnectedPeripheralsWithServices:
//  它对**已被系统 / 其它 App 连接**的外设同样返回（正因如此扫描看不到它们）。
//  JS 侧拿到 identifier 后直接用 ble-plx connectToDevice 连接。
//
#import <React/RCTBridgeModule.h>
#import <CoreBluetooth/CoreBluetooth.h>

@interface BondedBle : NSObject <RCTBridgeModule>
@end

@implementation BondedBle {
  CBCentralManager *_central;
  RCTPromiseResolveBlock _resolve;
}

RCT_EXPORT_MODULE();

+ (BOOL)requiresMainQueueSetup { return NO; }

- (NSArray<CBUUID *> *)services {
  return @[
    [CBUUID UUIDWithString:@"6E400001-B5A3-F393-E0A9-77656C6F6F70"],
    [CBUUID UUIDWithString:@"6E400001-B5A3-F393-E0A9-E50E24DCCA9E"],
    [CBUUID UUIDWithString:@"6E400001-B5A3-F393-E0A9-77757C7F7F70"],
  ];
}

RCT_EXPORT_METHOD(list:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject) {
  _resolve = resolve;
  if (!_central) {
    _central = [[CBCentralManager alloc] initWithDelegate:self queue:nil options:nil];
    return;
  }
  [self emit];
}

- (void)centralManagerDidUpdateState:(CBCentralManager *)central {
  [self emit];
}

- (void)emit {
  if (!_resolve) return;
  NSMutableArray *out = [NSMutableArray array];
  if (@available(iOS 7.0, *)) {
    NSArray<CBPeripheral *> *rows = [_central retrieveConnectedPeripheralsWithServices:[self services]];
    for (CBPeripheral *p in rows) {
      [out addObject:@{@"id": p.identifier.UUIDString, @"name": (p.name.length ? p.name : @"COROS 手表"), @"connected": @YES}];
    }
  }
  RCTPromiseResolveBlock done = _resolve;
  _resolve = nil;
  done(out);
}

@end
