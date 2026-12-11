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
| [`dressings`](content-blocks-animators.md#content-dressings) | Dressings | `setDressing`, `deleteDressing` |
| [`materialProfiles`](content-blocks-animators.md#content-materialProfiles) | Physical profiles | `setMaterialProfile`, `deleteMaterialProfile` |
| [`uiDocuments`](content-blocks-animators.md#content-uiDocuments) | UI documents | `setUiDocument`, `deleteUiDocument` |
| [`modes`](content-blocks-animators.md#content-modes) | Game modes | `setModes` |
| [`behaviorGroups`](content-blocks-animators.md#content-behaviorGroups) | Behavior groups | `setBehaviorGroups` |
| [`shell`](content-blocks-animators.md#content-shell) | Game shell | `setShell` |
| [`eventCues`](content-blocks-animators.md#content-eventCues) | Event sounds | `setEventCues` |
| [`uiThemes`](content-blocks-animators.md#content-uiThemes) | UI themes | `setUiTheme`, `deleteUiTheme` |
| [`dialogues`](content-blocks-animators.md#content-dialogues) | Dialogues | `setDialogue`, `deleteDialogue`, `graphEdit` |
| [`speakers`](content-blocks-animators.md#content-speakers) | Speakers | `setSpeaker`, `deleteSpeaker` |
| [`dialogueSettings`](content-blocks-animators.md#content-dialogueSettings) | Dialogue settings | `setDialogueSettings` |
| [`timelines`](content-blocks-animators.md#content-timelines) | Timelines | `setTimeline`, `deleteTimeline` |
| [`graphs`](content-blocks-animators.md#content-graphs) | Graphs | `setGraph`, `deleteGraph`, `graphEdit` |
| [`tags`](content-blocks-animators.md#content-tags) | Tags | `setTags` |
| [`loadable`](content-blocks-loadable.md#content-loadable) | Loadable resources | `setLabels`, `setAddress` |
| [`collisionLayers`](content-blocks-loadable.md#content-collisionLayers) | Collision layers | `setCollisionLayers` |
| [`lightLayers`](content-blocks-loadable.md#content-lightLayers) | Light layers | `setLightLayers` |
| [`netEndpoints`](content-blocks-loadable.md#content-netEndpoints) | Network endpoints | `setNetEndpoints` |
| [`saveSchema`](content-blocks-loadable.md#content-saveSchema) | Project saves | `setSaveSchema` |
| [`settings`](content-blocks-loadable.md#content-settings) | Gameplay settings | `setSettings` |
| [`scenes`](content-blocks-loadable.md#content-scenes) | Scenes | `createScene`, `renameScene`, `deleteScene` |
| [`startScenes`](content-blocks-loadable.md#content-startScenes) | Start scenes | `setStartScenes` |
| [`assets`](content-blocks-loadable.md#content-assets) | Assets | `publishAsset`, `setAssetOptions`, `deleteAsset`, `importAssets`, `setLabels`, `setAddress` |
| [`prefabs`](content-blocks-loadable.md#content-prefabs) | Prefabs | `createPrefab`, `updatePrefab`, `instantiatePrefab`, `deletePrefab`, `createPrefabVariant`, `applyPrefabOverrides` |
| [`behaviors`](content-blocks-loadable.md#content-behaviors) | Behaviors | `publishBehavior`, `deleteBehavior` |
| [`behaviorTrust`](content-blocks-loadable.md#content-behaviorTrust) | Script trust | `acknowledgeBehaviorTrust`, `revokeBehaviorTrust` |
| [`lighting`](content-blocks-loadable.md#content-lighting) | Baked lighting | `setLighting` |
