// The example the landing runs: the Simfile and the map file beside it, handed to
// the engine as text through `files`, keyed exactly as the Simfile writes it.
import source from '../../../../../examples/small-town/Simfile?raw';
import town from '../../../../../examples/small-town/town.geojson?raw';

export interface ExampleFile {
  name: string;
  path: string;
  text: string;
}

export const example = {
  source,
  files: { './town.geojson': town } as Record<string, string>,
  shown: [
    { name: 'Simfile', path: 'examples/small-town/Simfile', text: source },
    { name: 'town.geojson', path: 'examples/small-town/town.geojson', text: town },
  ] as ExampleFile[],
};
