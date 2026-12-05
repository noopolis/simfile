// The example the landing runs: the Simfile and the map file beside it, handed to
// the engine as text through `files`, keyed exactly as the Simfile writes it.
import source from '../../../../../examples/tram-street/Simfile?raw';
import street from '../../../../../examples/tram-street/street.geojson?raw';

export interface ExampleFile {
  name: string;
  path: string;
  text: string;
}

export const example = {
  source,
  files: { './street.geojson': street } as Record<string, string>,
  shown: [
    { name: 'Simfile', path: 'examples/tram-street/Simfile', text: source },
    { name: 'street.geojson', path: 'examples/tram-street/street.geojson', text: street },
  ] as ExampleFile[],
};
