//
//  BleBulk.m —— FX-2628 iOS 原生整块 BLE 写帧（与 Android BleBulkModule 同名同参）
//
//  为什么要独立 CoreBluetooth 管理器：
//    react-native-ble-plx 3.5.1 的 iOS 实现把连接全部藏在 MultiplatformBleAdapter 的
//    Swift 类 BleClientManager 内部（`BlePlx.m` 只暴露 manager 属性，不公开连接表 /
//    CBPeripheral），没有可安全复用的公开 API。这里不改 ble-plx 的任何连接/认证/通知，
//    只通过 CBCentralManager 的 retrievePeripheralsWithIdentifiers / retrieveConnectedPeripherals
//    找到**系统里已经由 ble-plx 连上的那只表**，在它的 characteristics 上按 CoreBluetooth
//    的 canSendWriteWithoutResponse / peripheralIsReadyToSendWriteWithoutResponse 泵帧。
//  任何一步拿不到连接/特征（未连接、旧系统、服务已变、UUID 不对）都 reject BULK_UNAVAILABLE，
//  JS transport 会回退原来的 ble-plx JS 队列（绝不阻断安装）；真正写帧中连接断开/超时
//  reject BLE_WRITE_FAILED（Link 失败即断链，不静默重排）。
//

#import <Foundation/Foundation.h>
#import <CoreBluetooth/CoreBluetooth.h>
#import <React/RCTBridgeModule.h>

@interface BleBulk : NSObject <RCTBridgeModule, CBCentralManagerDelegate, CBPeripheralDelegate>
@end

@implementation BleBulk {
  dispatch_queue_t _bleQueue;
  CBCentralManager *_central;
  CBPeripheral *_peripheral;
  CBCharacteristic *_characteristic;
  CBUUID *_serviceUUID;
  CBUUID *_characteristicUUID;
  NSString *_deviceId;
  NSArray<NSData *> *_frames;
  NSUInteger _nextIndex;
  BOOL _settled;
  RCTPromiseResolveBlock _resolve;
  RCTPromiseRejectBlock _reject;
  dispatch_source_t _timer;
}

RCT_EXPORT_MODULE(BleBulk);

+ (BOOL)requiresMainQueueSetup { return NO; }

- (void)beginWithDeviceId:(NSString *)deviceId
              serviceUUID:(CBUUID *)serviceUUID
       characteristicUUID:(CBUUID *)characteristicUUID
                   frames:(NSArray<NSData *> *)frames
                  resolve:(RCTPromiseResolveBlock)resolve
                   reject:(RCTPromiseRejectBlock)reject {
  _bleQueue = dispatch_queue_create("club.pyyl.blebulk", DISPATCH_QUEUE_SERIAL);
  _deviceId = [deviceId copy];
  _serviceUUID = serviceUUID;
  _characteristicUUID = characteristicUUID;
  _frames = frames;
  _nextIndex = 0;
  _settled = NO;
  _resolve = resolve;
  _reject = reject;

  dispatch_async(_bleQueue, ^{
    [self armTimeout];
    NSDictionary *options = @{CBCentralManagerOptionShowPowerAlertKey: @NO};
    self->_central = [[CBCentralManager alloc] initWithDelegate:self queue:self->_bleQueue options:options];
    if (self->_central.state == CBManagerStatePoweredOn) {
      [self retrieveAndStart];
    } else if (self->_central.state == CBManagerStatePoweredOff
               || self->_central.state == CBManagerStateUnauthorized
               || self->_central.state == CBManagerStateUnsupported) {
      [self rejectOnce:@"BULK_UNAVAILABLE" message:@"蓝牙不可用"];
    }
  });
}

- (void)armTimeout {
  if (_timer) return;
  NSUInteger frameCount = _frames.count;
  double seconds = MAX(8.0, 5.0 + (double)frameCount * 0.5);
  dispatch_source_t timer = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, _bleQueue);
  dispatch_source_set_timer(timer,
                            dispatch_time(DISPATCH_TIME_NOW, (int64_t)(seconds * NSEC_PER_SEC)),
                            DISPATCH_TIME_FOREVER,
                            (uint64_t)(100 * NSEC_PER_MSEC));
  __weak BleBulk *weakSelf = self;
  dispatch_source_set_event_handler(timer, ^{
    BleBulk *strongSelf = weakSelf;
    if (!strongSelf) return;
    [strongSelf rejectOnce:@"BLE_WRITE_FAILED" message:@"原生批量写入超时"];
  });
  _timer = timer;
  dispatch_resume(timer);
}

- (void)finishOnce {
  _settled = YES;
  if (_timer) {
    dispatch_source_cancel(_timer);
    _timer = nil;
  }
  if (_peripheral) {
    _peripheral.delegate = nil;
    _peripheral = nil;
  }
  _characteristic = nil;
  if (_central) {
    _central.delegate = nil;
    _central = nil;
  }
  _resolve = nil;
  _reject = nil;
}

- (void)resolveOnce {
  if (_settled) return;
  RCTPromiseResolveBlock done = _resolve;
  [self finishOnce];
  if (done) done(nil);
}

- (void)rejectOnce:(NSString *)code message:(NSString *)message {
  if (_settled) return;
  RCTPromiseRejectBlock fail = _reject;
  [self finishOnce];
  if (fail) fail(code, message ?: @"原生批量写入不可用", nil);
}

#pragma mark - CBCentralManagerDelegate

- (void)centralManagerDidUpdateState:(CBCentralManager *)central {
  if (_settled) return;
  if (central.state == CBManagerStatePoweredOn) {
    [self retrieveAndStart];
    return;
  }
  if (central.state == CBManagerStatePoweredOff
      || central.state == CBManagerStateUnauthorized
      || central.state == CBManagerStateUnsupported) {
    [self rejectOnce:@"BULK_UNAVAILABLE" message:@"蓝牙不可用"];
  }
}

- (void)retrieveAndStart {
  if (_settled || !_central) return;
  NSUUID *uuid = [[NSUUID alloc] initWithUUIDString:_deviceId ?: @""];
  if (!uuid) {
    [self rejectOnce:@"BULK_UNAVAILABLE" message:@"设备标识无效"];
    return;
  }
  NSMutableArray<CBPeripheral *> *candidates = [NSMutableArray array];
  NSArray<CBPeripheral *> *byId = [_central retrievePeripheralsWithIdentifiers:@[uuid]];
  if (byId.count) [candidates addObjectsFromArray:byId];
  if (_serviceUUID) {
    NSArray<CBPeripheral *> *byService = [_central retrieveConnectedPeripheralsWithServices:@[_serviceUUID]];
    if (byService.count) [candidates addObjectsFromArray:byService];
  }
  CBPeripheral *match = nil;
  for (CBPeripheral *peripheral in candidates) {
    if ([peripheral.identifier.UUIDString caseInsensitiveCompare:_deviceId] == NSOrderedSame) {
      match = peripheral;
      break;
    }
  }
  if (!match || match.state != CBPeripheralStateConnected) {
    [self rejectOnce:@"BULK_UNAVAILABLE" message:@"当前没有已连接的 GATT 会话"];
    return;
  }
  _peripheral = match;
  _peripheral.delegate = self;
  [_peripheral discoverServices:@[_serviceUUID]];
}

#pragma mark - CBPeripheralDelegate

- (void)peripheral:(CBPeripheral *)peripheral didDiscoverServices:(NSError *)error {
  if (_settled) return;
  if (error) {
    [self rejectOnce:@"BULK_UNAVAILABLE" message:error.localizedDescription ?: @"无法发现 GATT 服务"];
    return;
  }
  CBService *target = nil;
  for (CBService *service in peripheral.services) {
    if ([service.UUID isEqual:_serviceUUID]) {
      target = service;
      break;
    }
  }
  if (!target) {
    [self rejectOnce:@"BULK_UNAVAILABLE" message:@"目标 GATT 服务不存在"];
    return;
  }
  [peripheral discoverCharacteristics:@[_characteristicUUID] forService:target];
}

- (void)peripheral:(CBPeripheral *)peripheral
    didDiscoverCharacteristicsForService:(CBService *)service
    error:(NSError *)error {
  if (_settled) return;
  if (error) {
    [self rejectOnce:@"BULK_UNAVAILABLE" message:error.localizedDescription ?: @"无法发现写特征"];
    return;
  }
  CBCharacteristic *target = nil;
  for (CBCharacteristic *characteristic in service.characteristics) {
    if ([characteristic.UUID isEqual:_characteristicUUID]) {
      target = characteristic;
      break;
    }
  }
  if (!target) {
    [self rejectOnce:@"BULK_UNAVAILABLE" message:@"目标写特征不存在"];
    return;
  }
  if ((target.properties & CBCharacteristicPropertyWriteWithoutResponse) == 0) {
    [self rejectOnce:@"BULK_UNAVAILABLE" message:@"写特征不支持无响应写入"];
    return;
  }
  _characteristic = target;
  [self pumpFrames];
}

- (void)peripheralIsReadyToSendWriteWithoutResponse:(CBPeripheral *)peripheral {
  if (_settled) return;
  [self pumpFrames];
}

- (void)peripheral:(CBPeripheral *)peripheral didDisconnectPeripheral:(NSError *)error {
  if (_settled) return;
  [self rejectOnce:@"BLE_WRITE_FAILED" message:error.localizedDescription ?: @"写入过程中手表连接已断开"];
}

- (void)pumpFrames {
  if (_settled) return;
  if (!_peripheral || _peripheral.state != CBPeripheralStateConnected || !_characteristic) {
    [self rejectOnce:@"BLE_WRITE_FAILED" message:@"手表连接已断开"];
    return;
  }
  while (_nextIndex < _frames.count && _peripheral.canSendWriteWithoutResponse) {
    [_peripheral writeValue:_frames[_nextIndex]
          forCharacteristic:_characteristic
                       type:CBCharacteristicWriteWithoutResponse];
    _nextIndex += 1;
  }
  if (_nextIndex >= _frames.count) {
    [self resolveOnce];
  }
}

#pragma mark - React Native export

RCT_EXPORT_METHOD(writeCharacteristicBatch:(NSString *)deviceId
                  serviceUuid:(NSString *)serviceUuid
                  characteristicUuid:(NSString *)characteristicUuid
                  framesBase64:(NSArray *)framesBase64
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject) {
  NSString *dev = [deviceId isKindOfClass:[NSString class]] ? deviceId : @"";
  NSString *svc = [serviceUuid isKindOfClass:[NSString class]] ? serviceUuid : @"";
  NSString *chr = [characteristicUuid isKindOfClass:[NSString class]] ? characteristicUuid : @"";
  if (dev.length == 0 || chr.length == 0) {
    reject(@"BULK_UNAVAILABLE", @"缺少设备或特征标识", nil);
    return;
  }
  NSUUID *devUuid = [[NSUUID alloc] initWithUUIDString:dev];
  NSUUID *svcUuid = [[NSUUID alloc] initWithUUIDString:svc];
  NSUUID *chrUuid = [[NSUUID alloc] initWithUUIDString:chr];
  if (!devUuid || !svcUuid || !chrUuid) {
    reject(@"BULK_UNAVAILABLE", @"设备/服务/特征 UUID 无效", nil);
    return;
  }
  if (![framesBase64 isKindOfClass:[NSArray class]]) {
    reject(@"BLE_WRITE_FAILED", @"帧列表无效", nil);
    return;
  }
  NSMutableArray<NSData *> *frames = [NSMutableArray arrayWithCapacity:framesBase64.count];
  for (id item in framesBase64) {
    if (![item isKindOfClass:[NSString class]]) {
      reject(@"BLE_WRITE_FAILED", @"帧数据不是 base64 字符串", nil);
      return;
    }
    NSData *data = [[NSData alloc] initWithBase64EncodedString:(NSString *)item options:0];
    if (!data || data.length == 0) {
      reject(@"BLE_WRITE_FAILED", @"帧数据无法解码", nil);
      return;
    }
    [frames addObject:data];
  }
  if (frames.count == 0) {
    resolve(nil);
    return;
  }
  [self beginWithDeviceId:dev
              serviceUUID:[CBUUID UUIDWithNSUUID:svcUuid]
       characteristicUUID:[CBUUID UUIDWithNSUUID:chrUuid]
                   frames:frames
                  resolve:resolve
                   reject:reject];
}

@end
