"""
Generate TypeScript finders from all example markdown mappings (the data-finder-specs package).

Each mapping is generated into its own subdirectory under tests/generated_examples/.

Usage:
    uv run python example/generate_examples.py
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'scripts'))
from specs_source import mappings_dir  # noqa: E402

from mapping_markdown.markdown_mapping import load
from ts_generator.generator import generate

_EXAMPLES_DIR = str(mappings_dir())

_MAPPINGS = [
    'finance_mapping.md',
    'finance_mapping_embedded.md',
    'orgchart_mapping.md',
    'orgchart_inheritance_mapping.md',
    'orgchart_keyless_mapping.md',
    'companies_mapping.md',
    'diamond_mapping.md',
    'null_end_milestoning_mapping.md',
    'people_denormalised_mapping.md',
    'business_range_mapping.md',
    'business_range_infinity_mapping.md',
    'bitemporal_infinity_mapping.md',
    'bitemporal_dates_mapping.md',
    'processing_snapshot_mapping.md',
    'joins_through_tables_mapping.md',
    'join_conditions_mapping.md',
    'sql_queries_mapping.md',
    'schema_milestoning_mapping.md',
    'table_milestoning_mapping.md',
    'sql_query_sets_mapping.md',
    'sql_query_sets_embedded_mapping.md',
    'places_mapping.md',
    'milestoned_union_mapping.md',
    'tpch_bih_mapping.md',
]

if __name__ == '__main__':
    _root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    for mapping_file in _MAPPINGS:
        mapping_path = os.path.join(_EXAMPLES_DIR, mapping_file)
        mapping = load(mapping_path)
        name = mapping_file.replace('.md', '').replace('_mapping', '')
        out_dir = os.path.join(_root, 'tests', 'generated_examples', name)
        os.makedirs(out_dir, exist_ok=True)
        print(f'\n--- {mapping_file} → tests/generated_examples/{name}/')
        generate(mapping, out_dir)
    print('\nDone.')
