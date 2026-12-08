import { holderAccessProfile } from "./access.js";
import { parseMemberId } from "./cohorts.js";
import type { Simfile } from "./model.js";
import { placeRestAllowed, type SimfileMovementProfile } from "./profiles.js";

const placesOfWeighted = (places: readonly string[] | Readonly<Record<string, number>>): string[] =>
  Array.isArray(places) ? [...places] : Object.keys(places);

/** Cross-record validation for `movement_profiles`, `classes`, `rest_classes`, and `groups`. */
export const validateProfilesAndGroups = (simfile: Simfile): void => {
  const profiles = simfile.movement_profiles ?? {};
  const checkProfileRef = (profileId: string | undefined, owner: string): SimfileMovementProfile | undefined => {
    if (profileId === undefined) return undefined;
    const found = profiles[profileId];
    if (!found) throw new Error(`${owner} references unknown movement profile ${profileId}`);
    return found;
  };
  for (const [profileId, spec] of Object.entries(profiles)) {
    if (spec.flow_groups === true && simfile.navigation?.flow_groups !== true) throw new Error(`movement profile ${profileId} flow_groups needs navigation.flow_groups: true`);
    if (spec.flow_groups === true && !spec.classes?.length) throw new Error(`movement profile ${profileId} flow_groups needs classes to ride`);
    if (spec.class_costs && spec.flow_groups !== true) throw new Error(`movement profile ${profileId} class_costs needs flow_groups: true`);
    for (const target of spec.switch_to ?? []) {
      if (target === profileId) throw new Error(`movement profile ${profileId} switch_to cannot name itself`);
      checkProfileRef(target, `movement profile ${profileId} switch_to`);
    }
  }
  for (const [placeId, place] of Object.entries(simfile.places)) {
    for (const profileId of Object.keys(place.rest_capacity ?? {})) {
      checkProfileRef(profileId, `place ${placeId} rest_capacity`);
    }
  }
  const reachableProfiles = (startId: string): SimfileMovementProfile[] => {
    const seen = new Set<string>([startId]);
    const queue = [startId];
    const out: SimfileMovementProfile[] = [];
    while (queue.length > 0) {
      const id = queue.shift()!;
      const spec = profiles[id];
      if (!spec) continue;
      out.push(spec);
      for (const next of spec.switch_to ?? []) {
        if (!seen.has(next)) { seen.add(next); queue.push(next); }
      }
    }
    return out;
  };
  const restableByReachable = (placeClasses: readonly string[] | undefined, startId: string): boolean =>
    reachableProfiles(startId).some((spec) => placeRestAllowed(placeClasses, spec.rest_classes));

  for (const [id, set] of Object.entries(simfile.access ?? {})) {
    checkProfileRef(set.profile, `access ${id}`);
  }
  for (const [id, body] of Object.entries(simfile.bodies ?? {})) {
    checkProfileRef(body.profile, `body ${id}`);
  }

  const hasNetwork = simfile.navigation !== undefined;
  let needsNetwork = false;
  const initialPlaceProfileCounts = new Map<string, number>();
  for (const [id, actor] of Object.entries(simfile.actors ?? {})) {
    const profileId = holderAccessProfile(simfile, actor);
    const profile = checkProfileRef(profileId, `actor ${id}`);
    if (actor.speed !== undefined || profile !== undefined) needsNetwork = true;
    const startPlace = simfile.presence[id];
    if (startPlace !== undefined && profileId !== undefined) {
      const key = `${startPlace}\u0000${profileId}`;
      initialPlaceProfileCounts.set(key, (initialPlaceProfileCounts.get(key) ?? 0) + 1);
    }
    if (profile?.rest_classes && profileId !== undefined) {
      if (startPlace !== undefined && simfile.places[startPlace] && !placeRestAllowed(simfile.places[startPlace]!.classes, profile.rest_classes)) {
        throw new Error(`actor ${id} starts at place ${startPlace}, which does not allow profile ${profileId} to rest`);
      }
      for (const [index, goal] of (actor.goals ?? []).entries()) {
        const place = simfile.places[goal.at];
        if (place && !restableByReachable(place.classes, profileId)) {
          throw new Error(`actor ${id} goal ${index} targets place ${goal.at}, which does not allow profile ${profileId} to rest`);
        }
      }
    }
  }
  for (const [key, count] of initialPlaceProfileCounts) {
    const [placeId, profileId] = key.split("\u0000") as [string, string];
    const cap = simfile.places[placeId]?.rest_capacity?.[profileId];
    if (cap !== undefined && count > cap) {
      throw new Error(`place ${placeId} starts with ${count} actors of profile ${profileId}, exceeding rest_capacity ${cap}`);
    }
  }

  for (const [id, cohort] of Object.entries(simfile.cohorts ?? {})) {
    const profileId = holderAccessProfile(simfile, cohort);
    const profile = checkProfileRef(profileId, `cohort ${id}`);
    if (cohort.params.speed !== undefined || profile !== undefined) needsNetwork = true;
    if (profile?.rest_classes && profileId !== undefined) {
      for (const [anchor, weighted] of Object.entries(cohort.anchors)) {
        for (const placeId of placesOfWeighted(weighted)) {
          const place = simfile.places[placeId];
          // Flow groups riding a profile fetch their vehicles from the rest place nearest a start they cannot rest at.
          const ok = anchor === cohort.start && !profile.flow_groups
            ? placeRestAllowed(place?.classes, profile.rest_classes)
            : restableByReachable(place?.classes, profileId);
          if (place && !ok) {
            throw new Error(`cohort ${id} anchor ${anchor} names place ${placeId}, which does not allow profile ${profileId} to rest`);
          }
        }
      }
      for (const [index, goal] of cohort.goals.entries()) {
        const targets = typeof goal.at === "string"
          ? (Object.hasOwn(cohort.anchors, goal.at) ? [] : [goal.at])
          : Object.keys(goal.at);
        for (const placeId of targets) {
          const place = simfile.places[placeId];
          if (place && !restableByReachable(place.classes, profileId)) {
            throw new Error(`cohort ${id} goal ${index} targets place ${placeId}, which does not allow profile ${profileId} to rest`);
          }
        }
      }
    }
    if (cohort.group_size !== undefined) {
      const minSize = typeof cohort.group_size === "number" ? cohort.group_size : cohort.group_size.uniform[0];
      if (minSize > cohort.count) {
        throw new Error(`cohort ${id} group_size minimum ${minSize} exceeds cohort count ${cohort.count}`);
      }
    } else if (cohort.cohesion !== undefined || cohort.split !== undefined || cohort.rejoin !== undefined) {
      throw new Error(`cohort ${id} declares group options (cohesion, split, rejoin) without group_size`);
    }
  }

  if (needsNetwork && !hasNetwork) {
    throw new Error("movement profiles and speeds derive trips from a map or navigation, and the world has neither");
  }

  const seenMember = new Map<string, string>();
  for (const [groupId, group] of Object.entries(simfile.groups ?? {})) {
    for (const member of group.members) {
      const parsed = parseMemberId(member);
      if (parsed && simfile.cohorts?.[parsed.cohort]) {
        throw new Error(`group ${groupId} member ${member} is a cohort member; use cohort group_size instead`);
      }
      if (!Object.hasOwn(simfile.presence, member)) {
        throw new Error(`group ${groupId} member ${member} has no presence`);
      }
      const existing = seenMember.get(member);
      if (existing !== undefined) {
        throw new Error(`actor ${member} belongs to both group ${existing} and group ${groupId}`);
      }
      seenMember.set(member, groupId);
    }
  }
};
