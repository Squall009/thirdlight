/**
 * A place where somebody can do something: a bench, a corner to meet at, the
 * counter of a stall. The script Day gives its spots to people whose day has
 * what it is for; where they stand and which way they look comes from this
 * object.
 */
export const properties = {
  what: property.string('waits', { label: 'What one does here', tooltip: 'As people\'s days name it: talks, sits, works, shops, looks… The animator\'s state of that name is what they do.' }),
  people: property.number(1, { min: 1, max: 8, step: 1, label: 'Room for' }),
  circle: property.boolean(false, { label: 'In a circle', tooltip: 'They stand round the middle and look at each other, else in a row and all look ahead.' }),
  gap: property.number(0.75, { min: 0, label: 'Metres apart' }),
  before: property.number(0, { label: 'Metres in front of it', tooltip: 'How far before this object they stand: in front of a bench, which they then sit down on.' }),
  toward: property.boolean(false, { label: 'They look at it', tooltip: 'At a shop window, over a counter; else away from it, as from a bench.' }),
  from: property.number(0, { min: 0, max: 24, step: 0.5, group: 'Hours', label: 'Open from' }),
  to: property.number(24, { min: 0, max: 24, step: 0.5, group: 'Hours', label: 'Open until' }),
  needs: property.entityRef(null, { group: 'Hours', label: 'Only with somebody at', tooltip: 'Another place: one can shop at a stall only while its keeper is there.' }),
};

export default {
  onEnable() {
    // Nothing to do: a place is only looked up.
  },
};
