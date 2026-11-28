# FumeWatch


# API's and Data Used:
- Nasa Firms (Active and Historical Fire Data)
- Nasa Power (Meteorological Data: Temperature, Humidity, etc.)

# Clustering Algorithm
need to add details on clustring algo

# Predictive Models
 gonna add how our 3-4 models work here and how and why they use the clusterd fires 

# Hardware Integration
Need to add wasiq's hardware schematics and 3d Model with an explanation here

# Research Abstract
Need to add link to research abstract/paper here


# Challanges we faced
During live inference testing, we found that out of 580 registered PM2.5 sensors across Pakistan on OpenAQ, only 162 (27.9%) are usable because 61% have stopped reporting data altogether, while others suffer from incomplete hourly logs or server-side HTTP 500 API errors. A key technical hurdle we resolved was a consistent 3-hour reporting delay on the Hawanama network that initially caused strict recency filters to drop all 70 of its working sensors, which we fixed by expanding the fetch window to 32 hours and allowing up to a 4-hour delay.  Moreover, due to limited ground based sensor readings, we would take readings from sensors within 50km of that region and if that region does not have any sensors within 50km, use cams data as fallback. However, cams data is experimental since our model has not been trained on it.

Even with those sensors recovered, the geographic distribution remains heavily concentrated in major urban centers like Lahore and Islamabad, leaving large parts of rural Sindh, KP, Balochistan, and Gilgit-Baltistan uncovered and limiting sensor-only coverage to just 16% of the country and 48% of recent fire events, meaning we will need to combine live ground sensors with CAMS data to achieve nationwide coverage.


To further fix this we propose employing a hardware based solution that reports AQI and PM2.5 data for regions where no AQI monitors exist, and also alerts local authorities about it. Although we have fallbacks in place, this low-cost hardware gives us real, on-the-ground readings where none are otherwise available. We have included hardware as part of our project, along with 3D models and a paper explaining our methodology, and we encourage the judges to read it.
