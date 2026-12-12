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
  NSArray<NSString *> *_knownIds;
}

RCT_EXPORT_MODULE();

+ (BOOL)requiresMainQueueSetup { return NO; }

- (NSArray<CBUUID *> *)services {
  return @[
    [CBUUID UUIDWithString:@"6E400001-B5A3-F393-E0A9-77656C6F6F70"],
    [CBUUID UUIDWithString:@"6E400001-B5A3-F393-E0A9-E50E24DCCA9E"],
    [CBUUID UUIDWithString:@"6E400001-B5A3-F393-E0A9-77757C7F7F70"],
    /* 通用 GATT：很多手表只暴露这些标准服务，COROS 的 UART 服务不广播时靠它们捞回设备。 */
    [CBUUID UUIDWithString:@"180D"],
    [CBUUID UUIDWithString:@"180F"],
    [CBUUID UUIDWithString:@"180A"],
    [CBUUID UUIDWithString:@"1812"],
  ];
}

RCT_EXPORT_METHOD(listWithIds:(NSArray<NSString *> *)ids
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject) {
  _knownIds = [ids copy];
  [self list:resolve reject:reject];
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
  NSMutableSet<NSString *> *seen = [NSMutableSet set];
  if (_knownIds.count) {
    NSMutableArray<NSUUID *> *uuids = [NSMutableArray array];
    for (NSString *s in _knownIds) { NSUUID *u = [[NSUUID alloc] initWithUUIDString:s]; if (u) [uuids addObject:u]; }
    for (CBPeripheral *p in [_central retrievePeripheralsWithIdentifiers:uuids]) {
      [seen addObject:p.identifier.UUIDString];
      [out addObject:@{@"id": p.identifier.UUIDString, @"name": (p.name.length ? p.name : @"COROS 手表"), @"connected": @(p.state == CBPeripheralStateConnected)}];
    }
  }
  if (@available(iOS 7.0, *)) {
    NSArray<CBPeripheral *> *rows = [_central retrieveConnectedPeripheralsWithServices:[self services]];
    for (CBPeripheral *p in rows) {
      if ([seen containsObject:p.identifier.UUIDString]) continue;
      [out addObject:@{@"id": p.identifier.UUIDString, @"name": (p.name.length ? p.name : @"COROS 手表"), @"connected": @YES}];
    }
  }
  RCTPromiseResolveBlock done = _resolve;
  _resolve = nil;
  done(out);
}

@end
