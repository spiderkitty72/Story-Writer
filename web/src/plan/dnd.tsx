import {
  closestCorners,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
  type UniqueIdentifier,
} from '@dnd-kit/core';
import { arrayMove, sortableKeyboardCoordinates, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useState, type ReactNode } from 'react';
import { cx } from '../components/ui';

export type Containers = Record<string, string[]>;

/** Sensors that work with a mouse, a keyboard, and on touch screens (press and hold to drag, so the page still scrolls). */
export function useDragSensors() {
  return useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
}
export const collision = closestCorners;

const findContainer = (c: Containers, id: UniqueIdentifier) => (String(id) in c ? String(id) : Object.keys(c).find((k) => c[k]!.includes(String(id))));

/**
 * State for sorting items across several lists (chapters on the corkboard, cells on the timeline).
 * `canLeave(container)` can stop an item leaving a list (a chapter must keep one scene).
 */
export function useMultiSort(initial: () => Containers, canLeave: (from: string, c: Containers) => boolean = () => true) {
  const [items, setItems] = useState<Containers>(initial);
  const [active, setActive] = useState<string | null>(null);
  const [origin, setOrigin] = useState<string | null>(null);

  const onDragStart = (id: UniqueIdentifier) => {
    setActive(String(id));
    setOrigin(findContainer(items, id) ?? null);
  };
  const onDragOver = (e: DragOverEvent) => {
    const { active: a, over } = e;
    if (!over) return;
    const from = findContainer(items, a.id);
    const to = findContainer(items, over.id);
    if (!from || !to || from === to) return;
    if (!canLeave(from, items)) return;
    setItems((c) => {
      const fromItems = c[from]!.filter((x) => x !== a.id);
      const toItems = [...c[to]!];
      const overIndex = toItems.indexOf(String(over.id));
      toItems.splice(overIndex >= 0 ? overIndex : toItems.length, 0, String(a.id));
      return { ...c, [from]: fromItems, [to]: toItems };
    });
  };
  /** Returns the final lists and which list the item ended in, or null if nothing changed. */
  const onDragEnd = (e: DragEndEvent): { items: Containers; to: string; from: string | null } | null => {
    const { active: a, over } = e;
    setActive(null);
    const to = findContainer(items, a.id);
    if (!over || !to) return null;
    const list = items[to]!;
    const oldIndex = list.indexOf(String(a.id));
    const overIndex = list.indexOf(String(over.id));
    let next = items;
    if (overIndex >= 0 && oldIndex !== overIndex) {
      next = { ...items, [to]: arrayMove(list, oldIndex, overIndex) };
      setItems(next);
    }
    if (next === items && origin === to && oldIndex === overIndex) return null;
    return { items: next, to, from: origin };
  };
  return { items, setItems, active, onDragStart, onDragOver, onDragEnd, cancel: () => setActive(null) };
}

export type DragProps = Record<string, unknown>;

/** A sortable wrapper. The drag props go on the card's own button, so there is one focusable control per card. */
export function SortableItem({ id, children, disabled }: { id: string; children: (drag: DragProps) => ReactNode; disabled?: boolean }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id, disabled });
  const { role: _r, tabIndex: _t, ...a11y } = attributes;
  return (
    <div ref={setNodeRef} style={{ transform: CSS.Translate.toString(transform), transition }} className={cx('touch-manipulation', isDragging && 'opacity-40')}>
      {children(disabled ? {} : { ...a11y, ...listeners })}
    </div>
  );
}

export function DropZone({ id, children, className }: { id: string; children: ReactNode; className?: string }) {
  const { setNodeRef, isOver } = useDroppable({ id });
  return (
    <div ref={setNodeRef} className={cx(className, isOver && 'bg-accent-soft/50')}>
      {children}
    </div>
  );
}
