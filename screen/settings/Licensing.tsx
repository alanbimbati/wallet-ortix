import React, { useState } from 'react';
import { ListRenderItem, Pressable, StyleSheet } from 'react-native';

import BlueText from '../../components/BlueText';
import SafeAreaFlatList from '../../components/SafeAreaFlatList';
import { useTheme } from '../../components/themes';
import loc from '../../loc';
import licences from '../../models/ortixLicences.json'; // written by scripts/gen-licences.py

type Component = (typeof licences.components)[number];

const Licensing = () => {
  const [open, setOpen] = useState<number>();
  const { colors } = useTheme();
  const secondary = { color: colors.alternativeTextColor };

  const renderItem: ListRenderItem<Component> = ({ item, index }) => (
    <>
      {item.section !== licences.components[index - 1]?.section && (
        <BlueText bold style={styles.section}>
          {item.section}
        </BlueText>
      )}
      <Pressable accessibilityRole="button" style={styles.row} onPress={() => setOpen(open === index ? undefined : index)}>
        <BlueText>
          {item.name} {item.version}
        </BlueText>
        <BlueText style={secondary}>{item.licence}</BlueText>
      </Pressable>
      {open === index && item.text !== undefined && (
        <BlueText selectable style={styles.text}>
          {licences.texts[item.text]}
        </BlueText>
      )}
    </>
  );

  return (
    <SafeAreaFlatList
      data={licences.components}
      extraData={open}
      keyExtractor={(_, index) => String(index)}
      renderItem={renderItem}
      contentInsetAdjustmentBehavior="automatic"
      ListHeaderComponent={
        <>
          <BlueText style={styles.row}>{loc.settings.licenses_intro}</BlueText>
          <BlueText style={[styles.row, secondary]}>{loc.settings.licenses_source}</BlueText>
        </>
      }
    />
  );
};

const styles = StyleSheet.create({
  row: { paddingHorizontal: 16, paddingVertical: 8 },
  section: { paddingHorizontal: 16, paddingTop: 24, fontSize: 18 },
  text: { paddingHorizontal: 16, paddingBottom: 16, fontSize: 12 },
});

export default Licensing;
