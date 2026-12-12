/**
 * LoginPromptHost —— 全局「登录引力号」弹窗宿主（只挂一次）
 *
 * 任何页面调用 `openLoginPrompt()`，这里就弹唯一的 `AccountLoginSheet`。
 * 不用 toast：输入法抬起时 toast 会被挡住。
 */
import React, {useEffect, useState} from 'react';
import {AccountLoginSheet} from '../components/AccountLoginSheet';
import {DEFAULT_LOGIN_HINT, setLoginPromptListener} from './loginPrompt';

export function LoginPromptHost() {
  const [visible, setVisible] = useState(false);
  const [hint, setHint] = useState(DEFAULT_LOGIN_HINT);

  useEffect(() => {
    return setLoginPromptListener(next => {
      setHint(next);
      setVisible(true);
    });
  }, []);

  return (
    <AccountLoginSheet
      visible={visible}
      hint={hint}
      onClose={() => setVisible(false)}
      onLoggedIn={() => setVisible(false)}
    />
  );
}
