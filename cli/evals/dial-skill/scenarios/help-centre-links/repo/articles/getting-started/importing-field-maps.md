---
title: Importing field maps
slug: importing-field-maps
category: getting-started
---
Import your field boundaries from a shapefile or a KML file instead of drawing each field.

{% steps %}
1. Go to **Fields → Import**.
2. Choose the file. Quiet Furrow reads `.shp` (with its `.dbf` and `.shx`), `.kml` and `.geojson`.
3. Match the column that holds each field's name.
4. Check the map and press **Import**.
{% endsteps %}

![The import screen with three fields on the map](/images/field-import.png)

{% callout %}
Fields you import replace no field you already have: a field with the same name is added as a second field.
{% endcallout %}
