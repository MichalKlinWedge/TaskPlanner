/** Zębatka w nagłówku: menu rozwijane „Ustawienia” / „Współpracownicy” / „Przestrzenie” (jak na webie). */
import { router, usePathname, type Href } from 'expo-router';
import { useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { Modal, Pressable, StyleSheet, Text, useWindowDimensions, View, type StyleProp, type ViewStyle } from 'react-native';

import { usePalette } from './ui';

const ITEMS: { href: Href & string; icon: string; label: string }[] = [
  { href: '/settings', icon: '⚙︎', label: 'Ustawienia' },
  { href: '/collaborators', icon: '👥', label: 'Współpracownicy' },
  { href: '/workspaces', icon: '🗂️', label: 'Przestrzenie' },
];

type Anchor = { x: number; y: number; w: number; h: number };

/** Przycisk (zębatka z `children`), który rozwija pod sobą menu. */
export function SettingsMenuButton({ accessibilityLabel, style, children }: { accessibilityLabel: string; style: StyleProp<ViewStyle>; children: ReactNode }) {
  const p = usePalette();
  const ref = useRef<ComponentRef<typeof View>>(null);
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const { width } = useWindowDimensions();
  const path = usePathname();
  const close = () => setAnchor(null);
  const open = () => {
    const view = ref.current;
    if (!view) return setAnchor({ x: width - 40, y: 0, w: 32, h: 40 });
    view.measureInWindow((x, y, w, h) => setAnchor({ x, y, w, h }));
  };
  const go = (href: Href) => {
    close();
    router.push(href);
  };
  return (
    <Pressable ref={ref} accessibilityRole="button" accessibilityLabel={accessibilityLabel} accessibilityState={{ expanded: !!anchor }} hitSlop={4} onPress={open} style={style}>
      {children}
      <Modal visible={!!anchor} transparent animationType="fade" onRequestClose={close} statusBarTranslucent navigationBarTranslucent>
        <Pressable accessibilityLabel="Zamknij menu" style={StyleSheet.absoluteFill} onPress={close} />
        {anchor ? (
          <View
            accessibilityRole="menu"
            accessibilityLabel="Ustawienia"
            style={[styles.menu, { top: anchor.y + anchor.h + 2, right: Math.max(8, width - anchor.x - anchor.w), backgroundColor: p.card, borderColor: p.border }]}
          >
            {ITEMS.map((i) => {
              const current = path === i.href;
              return (
                <Pressable
                  key={i.href}
                  accessibilityRole="menuitem"
                  accessibilityState={{ selected: current }}
                  onPress={() => go(i.href)}
                  style={({ pressed }) => [styles.item, pressed ? { backgroundColor: p.selected } : null]}
                >
                  <Text style={[styles.icon, { color: p.fg }]}>{i.icon}</Text>
                  <Text style={{ color: current ? p.accent : p.fg, fontSize: 16, fontWeight: current ? '600' : '400' }}>{i.label}</Text>
                </Pressable>
              );
            })}
          </View>
        ) : null}
      </Modal>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  menu: { position: 'absolute', minWidth: 220, borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, paddingVertical: 4, elevation: 8, shadowColor: '#000', shadowOpacity: 0.2, shadowRadius: 8, shadowOffset: { width: 0, height: 2 } },
  item: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 12 },
  icon: { width: 24, textAlign: 'center', fontSize: 17 },
});
