import React from 'react';
import {Image, Linking, ScrollView, StyleSheet, View} from 'react-native';
import {useSafeNavigation as useNavigation} from '../../app/navigation/useSafeNavigation';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {colors, radius, space} from '../../design/tokens';
import {PageHeader} from '../../ui/PageHeader';
import {Text} from '../../ui/Text';
import {Pressable} from '../../ui/Pressable';
import {Avatar} from '../../ui/Avatar';
import {Icon} from '../../ui/Icon';
import {useSiteConfig} from '../../app/providers/SiteConfigProvider';
import type {RootStackParamList} from '../../app/navigation/types';

type Nav = NativeStackNavigationProp<RootStackParamList>;

/**
 * ThanksScreen —— 「致谢与贡献者」页（与网页 #p=thanks 同一份数据源 ui.thanks）。
 * 后台「站点内容 → 致谢与贡献者」编辑并发布后，App 与网页同时更新。
 */
export function ThanksScreen() {
  const insets = useSafeAreaInsets();
  const nav = useNavigation<Nav>();
  const site = useSiteConfig();
  const thanks = site.thanks;
  const open = (url?: string) => {
    const link = String(url || '').trim();
    if (/^https:\/\//i.test(link)) void Linking.openURL(link);
  };
  const title = thanks?.title || '致谢与贡献者';
  const hasContent = Boolean(thanks && thanks.groups.length + thanks.projects.length > 0);
  return (
    <View style={[styles.root, {paddingTop: insets.top}]}>
      <PageHeader title={title} onBack={() => nav.goBack()} />
      <ScrollView
        contentContainerStyle={{paddingHorizontal: space.screenPadding, paddingTop: space.s, paddingBottom: insets.bottom + 48}}
        showsVerticalScrollIndicator={false}>
        {thanks?.intro ? (
          <Text variant="caption" color="muted" style={styles.intro}>
            {thanks.intro}
          </Text>
        ) : null}
        {thanks && thanks.enabled === false ? (
          <View style={styles.empty}>
            <Text variant="caption" color="muted2" align="center">致谢页暂未开启。</Text>
          </View>
        ) : !hasContent ? (
          <View style={styles.empty}>
            <Text variant="caption" color="muted2" align="center">暂时还没有贡献者信息。</Text>
          </View>
        ) : (
          <>
            {(thanks?.groups || []).map((group, gi) => (
              <View key={group.id || `g${gi}`} style={styles.section}>
                <View style={styles.sectionHead}>
                  <Text variant="secondary" weight="700">{group.name || '贡献者'}</Text>
                  {group.note ? <Text variant="label" color="muted2">{group.note}</Text> : null}
                </View>
                {(group.members || []).map((member, mi) => (
                  <View key={member.id || `m${mi}`} style={styles.card}>
                    <Avatar name={member.name || '谢'} size={44} uri={member.avatar} />
                    <View style={styles.meta}>
                      <Text variant="secondary" weight="700" numberOfLines={1}>{member.name}</Text>
                      {member.role ? <Text variant="label" color="muted2">{member.role}</Text> : null}
                      {member.bio ? <Text variant="caption" color="muted" style={styles.bio}>{member.bio}</Text> : null}
                      {member.link ? (
                        <Pressable onPress={() => open(member.link)} scaleTo={0.96} style={styles.linkBtn}>
                          <Text variant="label" weight="700" color="accent">主页 ↗</Text>
                        </Pressable>
                      ) : null}
                    </View>
                  </View>
                ))}
              </View>
            ))}
            {(thanks?.projects || []).length ? (
              <View style={styles.section}>
                <Text variant="secondary" weight="700" style={styles.specialTitle}>特别致谢</Text>
                {(thanks?.projects || []).map((project, pi) => (
                  <View key={project.id || `p${pi}`} style={styles.card}>
                    {project.icon ? (
                      <Image source={{uri: project.icon}} style={styles.projectImg} resizeMode="cover" />
                    ) : (
                      <View style={styles.projectIcon}>
                        <Icon name="heart" size={20} color="accent" />
                      </View>
                    )}
                    <View style={styles.meta}>
                      <View style={styles.projectNameRow}>
                        <Text variant="secondary" weight="700" numberOfLines={1} style={{flexShrink: 1}}>{project.name}</Text>
                        {project.license ? (
                          <Text variant="label" color="muted2">{project.license}</Text>
                        ) : null}
                      </View>
                      {project.note ? <Text variant="caption" color="muted" style={styles.bio}>{project.note}</Text> : null}
                      {project.link ? (
                        <Pressable onPress={() => open(project.link)} scaleTo={0.96} style={styles.linkBtn}>
                          <Text variant="label" weight="700" color="accent">查看 ↗</Text>
                        </Pressable>
                      ) : null}
                    </View>
                  </View>
                ))}
              </View>
            ) : null}
          </>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  intro: {lineHeight: 20, marginBottom: space.m},
  empty: {paddingVertical: space.xxl, paddingHorizontal: space.l},
  section: {marginBottom: space.l},
  sectionHead: {flexDirection: 'row', alignItems: 'baseline', gap: space.s, marginBottom: space.s},
  specialTitle: {marginBottom: space.s},
  card: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: space.m,
    padding: space.m,
    marginBottom: space.s,
    backgroundColor: colors.panel,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  meta: {flex: 1, minWidth: 0, gap: 2},
  bio: {lineHeight: 18},
  linkBtn: {alignSelf: 'flex-start', paddingVertical: 4, marginTop: 2},
  projectIcon: {
    width: 44,
    height: 44,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accentSoft,
  },
  projectImg: {width: 44, height: 44, borderRadius: radius.md, backgroundColor: colors.panel2},
  projectNameRow: {flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap'},
});
