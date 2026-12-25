# Content documents

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

The project's content: one block per kind of document. Each block lists the ops that write it (the one mutation path).

<a id="content-index"></a>
## Content blocks

| Block | Name | Written by |
|---|---|---|
| [`environment`](content-blocks-environment.md#content-environment) | Environment | `setEnvironment` |
| [`input`](content-blocks-environment.md#content-input) | Input | `setInput` |
| [`materials`](content-blocks-materials.md#content-materials) | Materials | `setMaterial`, `deleteMaterial` |
| [`animators`](content-blocks-animators.md#content-animators) | Animator controllers | `setAnimator`, `deleteAnimator` |
| [`effects`](content-blocks-animators.md#content-effects) | Effects | `setEffect`, `deleteEffect`, `renameEffect`, `graphEdit` |
| [`scriptLibraries`](content-blocks-animators.md#content-scriptLibraries) | Script libraries | `setScriptLibrary`, `deleteScriptLibrary` |
| [`voxelKits`](content-blocks-animators.md#content-voxelKits) | Voxel kits | `setVoxelKit`, `deleteVoxelKit` |
| [`dressings`](content-blocks-animators.md#content-dressings) | Scatters | `setDressing`, `deleteDressing` |
| [`biomes`](content-blocks-animators.md#content-biomes) | Biomes | `setBiome`, `deleteBiome` |
| [`materialProfiles`](content-blocks-animators.md#content-materialProfiles) | Physical profiles | `setMaterialProfile`, `deleteMaterialProfile` |
| [`uiDocuments`](content-blocks-animators.md#content-uiDocuments) | UI documents | `setUiDocument`, `deleteUiDocument` |
| [`modes`](content-blocks-animators.md#content-modes) | Game modes | `setModes` |
| [`behaviorGroups`](content-blocks-animators.md#content-behaviorGroups) | Behavior groups | `setBehaviorGroups` |
| [`shell`](content-blocks-animators.md#content-shell) | Game shell | `setShell` |
| [`eventCues`](content-blocks-animators.md#content-eventCues) | Event sounds | `setEventCues` |
| [`uiThemes`](content-blocks-animators.md#content-uiThemes) | UI themes | `setUiTheme`, `deleteUiTheme` |
| [`dialogues`](content-blocks-animators.md#content-dialogues) | Dialogues | `setDialogue`, `deleteDialogue`, `graphEdit` |
| [`speakers`](content-blocks-animators.md#content-speakers) | Speakers | `setSpeaker`, `deleteSpeaker` |
| [`dialogueSettings`](content-blocks-dialogue-settings.md#content-dialogueSettings) | Dialogue settings | `setDialogueSettings` |
| [`timelines`](content-blocks-dialogue-settings.md#content-timelines) | Timelines | `setTimeline`, `deleteTimeline` |
| [`graphs`](content-blocks-dialogue-settings.md#content-graphs) | Graphs | `setGraph`, `deleteGraph`, `graphEdit` |
| [`tags`](content-blocks-dialogue-settings.md#content-tags) | Tags | `setTags` |
| [`loadable`](content-blocks-dialogue-settings.md#content-loadable) | Loadable resources | `setLabels`, `setAddress` |
| [`collisionLayers`](content-blocks-dialogue-settings.md#content-collisionLayers) | Collision layers | `setCollisionLayers` |
| [`lightLayers`](content-blocks-dialogue-settings.md#content-lightLayers) | Light layers | `setLightLayers` |
| [`netEndpoints`](content-blocks-dialogue-settings.md#content-netEndpoints) | Network endpoints | `setNetEndpoints` |
| [`saveSchema`](content-blocks-dialogue-settings.md#content-saveSchema) | Project saves | `setSaveSchema` |
| [`settings`](content-blocks-dialogue-settings.md#content-settings) | Gameplay settings | `setSettings` |
| [`scenes`](content-blocks-dialogue-settings.md#content-scenes) | Scenes | `createScene`, `renameScene`, `deleteScene` |
| [`startScenes`](content-blocks-dialogue-settings.md#content-startScenes) | Start scenes | `setStartScenes` |
| [`assets`](content-blocks-dialogue-settings.md#content-assets) | Assets | `publishAsset`, `setAssetOptions`, `deleteAsset`, `deleteResources`, `importAssets`, `updateAssets`, `setLabels`, `setAddress` |
| [`prefabs`](content-blocks-dialogue-settings.md#content-prefabs) | Prefabs | `createPrefab`, `updatePrefab`, `instantiatePrefab`, `deletePrefab`, `createPrefabVariant`, `applyPrefabOverrides` |
| [`behaviors`](content-blocks-dialogue-settings.md#content-behaviors) | Behaviors | `publishBehavior`, `deleteBehavior` |
| [`behaviorTrust`](content-blocks-dialogue-settings.md#content-behaviorTrust) | Script trust | `acknowledgeBehaviorTrust`, `revokeBehaviorTrust` |
| [`lighting`](content-blocks-dialogue-settings.md#content-lighting) | Baked lighting | `setLighting` |
