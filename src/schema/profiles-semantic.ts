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

  for (const [id, set] of Object.entries(simfile.access ?? {})) {
    checkProfileRef(set.profile, `access ${id}`);
  }
  for (const [id, body] of Object.entries(simfile.bodies ?? {})) {
    checkProfileRef(body.profile, `body ${id}`);
  }

  const hasNetwork = simfile.navigation !== undefined;
  let needsNetwork = false;
  for (const [id, actor] of Object.entries(simfile.actors ?? {})) {
    const profileId = holderAccessProfile(simfile, actor);
    const profile = checkProfileRef(profileId, `actor ${id}`);
    if (actor.speed !== undefined || profile !== undefined) needsNetwork = true;
    if (profile?.rest_classes) {
      const startPlace = simfile.presence[id];
      if (startPlace !== undefined && simfile.places[startPlace] && !placeRestAllowed(simfile.places[startPlace]!.classes, profile.rest_classes)) {
        throw new Error(`actor ${id} starts at place ${startPlace}, which does not allow profile ${profileId} to rest`);
      }
      for (const [index, goal] of (actor.goals ?? []).entries()) {
        const place = simfile.places[goal.at];
        if (place && !placeRestAllowed(place.classes, profile.rest_classes)) {
          throw new Error(`actor ${id} goal ${index} targets place ${goal.at}, which does not allow profile ${profileId} to rest`);
        }
      }
    }
  }

  for (const [id, cohort] of Object.entries(simfile.cohorts ?? {})) {
    const profileId = holderAccessProfile(simfile, cohort);
    const profile = checkProfileRef(profileId, `cohort ${id}`);
    if (cohort.params.speed !== undefined || profile !== undefined) needsNetwork = true;
    if (profile?.rest_classes) {
      for (const [anchor, weighted] of Object.entries(cohort.anchors)) {
        for (const placeId of placesOfWeighted(weighted)) {
          const place = simfile.places[placeId];
          if (place && !placeRestAllowed(place.classes, profile.rest_classes)) {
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
          if (place && !placeRestAllowed(place.classes, profile.rest_classes)) {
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
